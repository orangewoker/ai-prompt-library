import base64
import logging
import mimetypes
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
import httpx
from .database import SessionLocal
from .config import settings
from .models import Asset, Job, Provider, PromptProfile

logger = logging.getLogger("visual-prompt-library")
_provider_executors: dict[int, ThreadPoolExecutor] = {}
_provider_executors_lock = Lock()
_fallback_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="ai-worker")


def queue_job(job_id: int):
    """按服务商分发任务：同一服务商串行，不同服务商各自并行。"""
    db = SessionLocal()
    try:
        job = db.get(Job, job_id)
        asset = db.get(Asset, job.asset_id) if job else None
        provider_id = (job.provider_id if job and job.provider_id is not None else asset.provider_id if asset else None)
    finally:
        db.close()
    if not provider_id:
        _fallback_executor.submit(process_job, job_id)
        return
    with _provider_executors_lock:
        executor = _provider_executors.get(provider_id)
        if executor is None:
            executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix=f"ai-provider-{provider_id}")
            _provider_executors[provider_id] = executor
    executor.submit(process_job, job_id)


def build_messages(template: str, image_url: str, template_role: str = "system"):
    instruction = "Process the attached image according to the provided instructions. Follow their output format and language requirements exactly."
    messages = []
    if template_role == "user":
        instruction = template + "\n\n" + instruction
    else:
        messages.append({"role": "system", "content": template})
    messages.append({"role": "user", "content": [
        {"type": "text", "text": instruction},
        {"type": "image_url", "image_url": {"url": image_url}},
    ]})
    return messages


def response_text(body):
    choices = body.get("choices") or []
    if not choices:
        raise RuntimeError("视觉模型没有返回 choices")
    choice = choices[0]
    reason = choice.get("finish_reason")
    if reason == "length":
        raise RuntimeError("模型输出被截断（finish_reason=length），请提高模板 Max Tokens 或减少输出长度后重试；旧提示词已保留")
    if reason not in (None, "stop"):
        raise RuntimeError(f"模型未正常完成文本输出（finish_reason={reason}）")
    text = (choice.get("message") or {}).get("content") or ""
    if isinstance(text, list):
        text = "".join(part.get("text", "") for part in text if isinstance(part, dict))
    if not isinstance(text, str) or not text.strip():
        raise RuntimeError("视觉模型没有返回有效文本")
    return text.strip()


def process_job(job_id: int):
    db = SessionLocal()
    job = db.get(Job, job_id)
    if not job:
        db.close(); return
    try:
        job.status = "processing"; job.started_at = datetime.now(timezone.utc); db.commit()
        asset = db.get(Asset, job.asset_id)
        if asset:
            asset.status = "processing"; db.commit()
        provider_id = job.provider_id if job.provider_id is not None else asset.provider_id if asset else None
        profile_id = job.prompt_profile_id if job.prompt_profile_id is not None else asset.prompt_profile_id if asset else None
        provider = db.get(Provider, provider_id) if provider_id else None
        profile = db.get(PromptProfile, profile_id) if profile_id else None
        if not asset or not provider or not profile:
            raise RuntimeError("缺少 AI Provider 或视觉分析模板")
        if not asset.image_path:
            raise RuntimeError("该素材没有图片，无法进行视觉分析")
        raw = (settings.data_dir / asset.image_path.replace("\\", "/")).read_bytes()
        # 上传时素材已统一压缩并保存为 JPEG，不能再根据用户原始扩展名判断 MIME。
        mime = mimetypes.guess_type(asset.image_path)[0] or "image/jpeg"
        image_url = f"data:{mime};base64,{base64.b64encode(raw).decode()}"
        endpoint = provider.base_url.rstrip("/")
        if not endpoint.endswith("/chat/completions"):
            endpoint += "/chat/completions"
        headers = {"Content-Type": "application/json"}
        if provider.api_key:
            headers["Authorization"] = f"Bearer {provider.api_key}"
        model_name = job.model_name or asset.model_name or provider.model
        if not model_name:
            raise RuntimeError("素材未选择要使用的 AI 模型")
        payload = {"model": model_name, "temperature": profile.temperature, "max_tokens": profile.max_tokens,
                   "messages": build_messages(profile.system_prompt, image_url, provider.template_role)}
        logger.info("AI请求 job_id=%s provider_id=%s model=%s profile_id=%s template_role=%s template_chars=%s max_tokens=%s",
                    job_id, provider.id, model_name, profile.id, provider.template_role, len(profile.system_prompt), profile.max_tokens)
        with httpx.Client(timeout=180) as client:
            response = client.post(endpoint, headers=headers, json=payload)
            response.raise_for_status()
            body = response.json()
        logger.info("AI响应 job_id=%s finish_reason=%s usage=%s", job_id,
                    (body.get("choices") or [{}])[0].get("finish_reason"), body.get("usage"))
        text = response_text(body)
        asset.ai_original_text = text.strip(); asset.prompt_text = text.strip(); asset.status = "completed"; asset.error_message = ""
        asset.provider_id = provider.id; asset.model_name = model_name; asset.prompt_profile_id = profile.id
        job.status = "completed"; job.finished_at = datetime.now(timezone.utc); db.commit()
        logger.info("AI分析完成 asset_id=%s provider=%s", asset.id, provider.name)
    except Exception as exc:
        logger.exception("AI分析失败 job_id=%s", job_id)
        # 失败可能发生在提交新结果时；先回滚，确保旧文本不会被部分写入。
        db.rollback()
        job = db.get(Job, job_id)
        if not job:
            return
        job.status = "failed"; job.error_message = str(exc)[:2000]; job.finished_at = datetime.now(timezone.utc)
        asset = db.get(Asset, job.asset_id)
        if asset:
            asset.status = "failed"; asset.error_message = str(exc)[:2000]
        db.commit()
    finally:
        db.close()
