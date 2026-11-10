"""Portable category archives: paired image + UTF-8 TXT, without AI jobs."""
import hashlib
import json
import re
import shutil
import stat
import tempfile
import time
import zipfile
from io import BytesIO
from pathlib import Path, PurePosixPath
from threading import Lock
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from .config import settings
from .database import get_db
from .models import Asset, Category, User
from .security import require_auth

router = APIRouter(prefix="/api/v1/archives", tags=["archives"])
STAGING_ROOT = Path(tempfile.gettempdir()) / "vpl-category-archives"
MAX_UPLOAD = 512 * 1024 * 1024
MAX_EXPANDED = 2 * 1024 * 1024 * 1024
MAX_MEMBERS = 20000
MAX_IMAGE = 32 * 1024 * 1024
MAX_TEXT = 1024 * 1024
TTL = 24 * 60 * 60
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}
_locks: dict[str, Lock] = {}
_registry_lock = Lock()


def category_access(db: Session, user: User, category_id: int) -> Category:
    from .main import allowed_category_ids
    category = db.get(Category, category_id)
    if not category:
        raise HTTPException(404, "分类不存在")
    allowed = allowed_category_ids(user)
    if allowed is not None and category_id not in allowed:
        raise HTTPException(403, "你没有访问该分类的权限")
    return category


def private_media(relative: str) -> Path | None:
    if not relative:
        return None
    path = (settings.data_dir / relative.replace("\\", "/")).resolve()
    if not path.is_relative_to(settings.data_dir.resolve()):
        raise HTTPException(400, "素材文件路径无效")
    return path if path.is_file() else None


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_digest(path: Path) -> str:
    with path.open("rb") as stream:
        result = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def duplicate_asset(db: Session, category_id: int, prompt: str, image_hash: str) -> int | None:
    # Same image with a different prompt is a distinct entry. Scope deduplication
    # to the selected category, and recognize exported normalized images too.
    candidates = db.query(Asset).filter(Asset.category_id == category_id, Asset.prompt_text == prompt).all()
    for asset in candidates:
        if not image_hash:
            if not asset.image_path:
                return asset.id
        elif asset.image_hash == image_hash:
            return asset.id
        else:
            for relative in (asset.image_path, asset.thumbnail_path):
                path = private_media(relative)
                if path and file_digest(path) == image_hash:
                    return asset.id
    return None


@router.get("/export")
def export_zip(category_id: int, image_mode: str = Query("thumbnail", pattern="^(thumbnail|original)$"),
               db: Session = Depends(get_db), current_user: User = Depends(require_auth)):
    category = category_access(db, current_user, category_id)
    rows = db.query(Asset).filter(Asset.category_id == category_id).order_by(Asset.id).all()
    directory = Path(tempfile.mkdtemp(prefix="vpl-export-"))
    path = directory / "category.zip"
    try:
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
            for index, asset in enumerate(rows, 1):
                # Asset IDs disambiguate repeated original filenames.
                stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", Path(asset.original_filename).stem)[:100] or "prompt"
                name = f"{index:06d}_{asset.id}_{stem}"
                archive.writestr(name + ".txt", (asset.prompt_text or "").encode("utf-8"))
                if asset.image_path:
                    relative = asset.thumbnail_path if image_mode == "thumbnail" else asset.image_path
                    image = private_media(relative) or private_media(asset.image_path)
                    if image is None:
                        raise HTTPException(409, f"素材 #{asset.id} 的图片文件缺失，请先修复后再导出")
                    archive.write(image, name + image.suffix.lower())
        safe_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", category.name)[:100] or "category"
        return FileResponse(path, media_type="application/zip", filename=f"{safe_name}_{image_mode}.zip",
                            background=BackgroundTask(shutil.rmtree, directory, ignore_errors=True))
    except Exception:
        shutil.rmtree(directory, ignore_errors=True)
        raise


def validate_members(archive: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    members = archive.infolist()
    if len(members) > MAX_MEMBERS or sum(m.file_size for m in members) > MAX_EXPANDED:
        raise HTTPException(400, "ZIP 超过限制：最多 20000 个文件，解压后不超过 2 GB")
    result, seen = [], set()
    for member in members:
        name = member.filename.replace("\\", "/")
        pure = PurePosixPath(name)
        if (pure.is_absolute() or ".." in pure.parts or ":" in name or "\x00" in name
                or stat.S_ISLNK(member.external_attr >> 16) or member.flag_bits & 1):
            raise HTTPException(400, "ZIP 含不安全路径、符号链接或加密文件")
        if member.is_dir() or "__MACOSX" in pure.parts or pure.name.startswith("."):
            continue
        suffix = pure.suffix.lower()
        if suffix not in IMAGE_EXTENSIONS | {".txt"}:
            continue
        key = str(pure).casefold()
        if key in seen:
            raise HTTPException(400, f"ZIP 中有重复文件路径：{name}")
        seen.add(key)
        limit = MAX_TEXT if suffix == ".txt" else MAX_IMAGE
        if member.file_size > limit:
            raise HTTPException(400, f"单个文件过大：{name}（TXT 最大 1 MB，图片最大 32 MB）")
        result.append(member)
    return result


def write_state(directory: Path, state: dict):
    temporary = directory / "state.tmp"
    temporary.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
    temporary.replace(directory / "state.json")


def clean_expired():
    STAGING_ROOT.mkdir(parents=True, exist_ok=True)
    for directory in STAGING_ROOT.iterdir():
        if directory.is_dir() and re.fullmatch(r"[a-f0-9]{32}", directory.name) and time.time() - directory.stat().st_mtime > TTL:
            shutil.rmtree(directory, ignore_errors=True)
            with _registry_lock:
                _locks.pop(directory.name, None)


def read_state(token: str, user: User, db: Session) -> tuple[Path, dict]:
    if not re.fullmatch(r"[a-f0-9]{32}", token):
        raise HTTPException(404, "导入会话不存在")
    directory = STAGING_ROOT / token
    try:
        state = json.loads((directory / "state.json").read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, "导入会话已过期，请重新选择 ZIP")
    if state["owner_id"] != user.id:
        raise HTTPException(403, "不能访问其他账号的导入会话")
    if time.time() - state["created_at"] > TTL:
        raise HTTPException(410, "导入会话已过期，请重新选择 ZIP")
    category_access(db, user, state["category_id"])
    return directory, state


def public_entry(entry: dict) -> dict:
    return {key: entry[key] for key in ("index", "name", "has_image", "has_prompt", "duplicate", "warning", "error")}


@router.post("/preview")
def preview_zip(category_id: int = Form(...), file: UploadFile = File(...),
                db: Session = Depends(get_db), current_user: User = Depends(require_auth)):
    category_access(db, current_user, category_id)
    if not (file.filename or "").lower().endswith(".zip"):
        raise HTTPException(400, "请选择 ZIP 文件")
    clean_expired()
    token = uuid4().hex
    directory = STAGING_ROOT / token
    directory.mkdir(mode=0o700)
    try:
        with (directory / "source.zip").open("wb") as output:
            size = 0
            while chunk := file.file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    raise HTTPException(413, "ZIP 最大支持 512 MB")
                output.write(chunk)
        entries = []
        with zipfile.ZipFile(directory / "source.zip") as archive:
            groups: dict[str, list[zipfile.ZipInfo]] = {}
            for member in validate_members(archive):
                key = str(PurePosixPath(member.filename.replace("\\", "/")).with_suffix("")).casefold()
                groups.setdefault(key, []).append(member)
            seen_entries = set()
            for index, (_, members) in enumerate(sorted(groups.items())):
                texts = [m for m in members if Path(m.filename).suffix.lower() == ".txt"]
                pictures = [m for m in members if Path(m.filename).suffix.lower() in IMAGE_EXTENSIONS]
                entry = {"index": index, "name": str(PurePosixPath(members[0].filename.replace("\\", "/")).with_suffix("")),
                         "image_member": pictures[0].filename if pictures else "", "text_member": texts[0].filename if texts else "",
                         "has_image": bool(pictures), "has_prompt": False, "duplicate": False, "warning": "", "error": "", "image_hash": ""}
                try:
                    if len(pictures) > 1 or len(texts) > 1:
                        raise ValueError("同名文件匹配不唯一，请每个名称只保留一张图片和一个 TXT")
                    prompt = archive.read(texts[0]).decode("utf-8-sig") if texts else ""
                    entry["has_prompt"] = bool(prompt.strip())
                    if pictures:
                        data = archive.read(pictures[0])
                        with Image.open(BytesIO(data)) as image:
                            if image.format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > 40_000_000:
                                raise ValueError("仅支持 JPG、PNG、WEBP，图片像素不得超过 4000 万")
                            image.verify()
                        entry["image_hash"] = digest(data)
                    elif not prompt.strip():
                        raise ValueError("TXT 为空且没有配图")
                    if not pictures:
                        entry["warning"] = "无配图，将作为纯提示词导入"
                    elif not prompt.strip():
                        entry["warning"] = "无提示词，将仅保存图片，不触发反推"
                    signature = (prompt, entry["image_hash"])
                    entry["duplicate"] = signature in seen_entries or duplicate_asset(db, category_id, *signature) is not None
                    seen_entries.add(signature)
                except Exception as exc:
                    entry["error"] = "TXT 需要 UTF-8 编码" if isinstance(exc, UnicodeDecodeError) else str(exc)[:240]
                entries.append(entry)
        if not entries:
            raise HTTPException(400, "ZIP 内没有 JPG、PNG、WEBP 图片或 TXT 提示词")
        state = {"owner_id": current_user.id, "category_id": category_id, "created_at": time.time(), "entries": entries, "results": {}, "duplicate_mode": None}
        write_state(directory, state)
        return {"token": token, "total": len(entries), "valid": sum(not e["error"] for e in entries),
                "duplicates": sum(e["duplicate"] for e in entries), "warnings": sum(bool(e["warning"]) for e in entries),
                "entries": [public_entry(e) for e in entries]}
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError) as exc:
        shutil.rmtree(directory, ignore_errors=True)
        raise HTTPException(400, f"无法读取 ZIP：{str(exc)[:160]}")
    except Exception:
        shutil.rmtree(directory, ignore_errors=True)
        raise


class ImportBatch(BaseModel):
    start: int = Field(0, ge=0)
    limit: int = Field(20, ge=1, le=50)
    duplicate_mode: str = Field("skip", pattern="^(skip|new)$")


@router.post("/import/{token}")
def import_batch(token: str, payload: ImportBatch, db: Session = Depends(get_db), current_user: User = Depends(require_auth)):
    from .main import save_normalized_image
    read_state(token, current_user, db)
    with _registry_lock:
        lock = _locks.setdefault(token, Lock())
    with lock:
        directory, state = read_state(token, current_user, db)
        if state["duplicate_mode"] not in (None, payload.duplicate_mode):
            raise HTTPException(409, "导入开始后不能切换重复项处理方式")
        state["duplicate_mode"] = payload.duplicate_mode
        results = state["results"]
        batch_results = []
        with zipfile.ZipFile(directory / "source.zip") as archive:
            for entry in state["entries"][payload.start:payload.start + payload.limit]:
                key = str(entry["index"])
                if key in results:
                    batch_results.append(results[key])
                    continue
                result = {"index": entry["index"], "name": entry["name"], "status": "failed", "message": entry["error"]}
                image_path = thumb_path = None
                try:
                    if entry["error"]:
                        raise ValueError(entry["error"])
                    prompt = archive.read(entry["text_member"]).decode("utf-8-sig") if entry["text_member"] else ""
                    existing = duplicate_asset(db, state["category_id"], prompt, entry["image_hash"])
                    if existing is not None and payload.duplicate_mode == "skip":
                        result.update(status="skipped", message="目标分类中已存在相同图片与提示词", asset_id=existing)
                    else:
                        width = height = 0
                        filename = ""
                        if entry["image_member"]:
                            data = archive.read(entry["image_member"])
                            stamp = uuid4().hex
                            image_path = settings.image_dir / f"{stamp}.jpg"
                            thumb_path = settings.thumbnail_dir / f"{stamp}.webp"
                            width, height = save_normalized_image(data, image_path, thumb_path)
                            filename = PurePosixPath(entry["image_member"].replace("\\", "/")).name
                        asset = Asset(category_id=state["category_id"], original_filename=filename,
                                      image_path=image_path.relative_to(settings.data_dir).as_posix() if image_path else "",
                                      thumbnail_path=thumb_path.relative_to(settings.data_dir).as_posix() if thumb_path else "",
                                      image_hash=entry["image_hash"], prompt_text=prompt,
                                      width=width, height=height, status="saved" if prompt.strip() else "unprocessed")
                        db.add(asset)
                        db.flush()
                        asset_id = asset.id
                        db.commit()
                        result.update(status="imported", message="已保存，不调用 AI", asset_id=asset_id)
                except Exception as exc:
                    db.rollback()
                    for path in (image_path, thumb_path):
                        if path:
                            path.unlink(missing_ok=True)
                    result["message"] = str(exc)[:240]
                results[key] = result
                write_state(directory, state)
                batch_results.append(result)
        counts = {status: sum(r["status"] == status for r in results.values()) for status in ("imported", "skipped", "failed")}
        return {"total": len(state["entries"]), "processed": len(results), **counts, "items": batch_results,
                "done": len(results) == len(state["entries"])}
