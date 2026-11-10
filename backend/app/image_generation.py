"""调用 OpenAI 兼容生图接口，并在返回给浏览器前验证图片。"""

import base64
import binascii
import json
from io import BytesIO
from urllib.parse import urlsplit

import httpx
from PIL import Image


MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_RESPONSE_BYTES = (MAX_IMAGE_BYTES * 4 // 3) + 1024 * 1024
MAX_IMAGE_PIXELS = 32 * 1024 * 1024


class ImageGenerationError(Exception):
    def __init__(self, detail: str, status_code: int = 502):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def _read_limited(response: httpx.Response, limit: int) -> bytes:
    content_length = response.headers.get("content-length", "")
    if content_length.isdigit() and int(content_length) > limit:
        raise ImageGenerationError("生图服务返回的数据过大")
    parts = []
    total = 0
    for part in response.iter_bytes():
        total += len(part)
        if total > limit:
            raise ImageGenerationError("生图服务返回的数据过大")
        parts.append(part)
    return b"".join(parts)


def _decode_base64(value: str) -> bytes:
    if value.startswith("data:"):
        header, separator, value = value.partition(",")
        if not separator or ";base64" not in header.lower():
            raise ImageGenerationError("生图服务返回了无效的图片数据")
    if len(value) > (MAX_IMAGE_BYTES * 4 // 3) + 8:
        raise ImageGenerationError("生图服务返回的图片过大")
    try:
        data = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise ImageGenerationError("生图服务返回了无效的图片数据") from None
    if len(data) > MAX_IMAGE_BYTES:
        raise ImageGenerationError("生图服务返回的图片过大")
    return data


def _validate_image(data: bytes) -> str:
    try:
        with Image.open(BytesIO(data)) as image:
            mime = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}.get(image.format)
            if not mime:
                raise ImageGenerationError("生图服务返回的图片格式不受支持，仅支持 PNG、JPEG 和 WEBP")
            if image.width * image.height > MAX_IMAGE_PIXELS:
                raise ImageGenerationError("生图服务返回的图片尺寸过大")
            image.load()
            return mime
    except ImageGenerationError:
        raise
    except Exception:
        raise ImageGenerationError("生图服务返回的图片无法读取") from None


def _new_client() -> httpx.Client:
    return httpx.Client(timeout=httpx.Timeout(300, connect=15))


def generate_image(endpoint: str, api_key: str, model: str, prompt: str) -> tuple[bytes, str]:
    """返回一张已验证的图片；服务端密钥不会发送到图片下载地址。"""
    headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
    try:
        with _new_client() as client:
            with client.stream("POST", endpoint, headers=headers, json={"model": model, "prompt": prompt, "n": 1}) as response:
                response.raise_for_status()
                raw = _read_limited(response, MAX_RESPONSE_BYTES)
            try:
                result = json.loads(raw)
                item = result["data"][0]
                if not isinstance(item, dict):
                    raise ValueError
            except (ValueError, KeyError, IndexError, TypeError, UnicodeDecodeError):
                raise ImageGenerationError("生图服务没有返回有效的图片结果") from None

            encoded = item.get("b64_json")
            url = item.get("url")
            if isinstance(encoded, str) and encoded:
                data = _decode_base64(encoded)
            elif isinstance(url, str) and url.startswith("data:"):
                data = _decode_base64(url)
            elif isinstance(url, str) and url:
                parsed = urlsplit(url)
                if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
                    raise ImageGenerationError("生图服务返回的图片地址无效")
                # 不把 Provider 的 Authorization 带到可能是第三方的图片地址。
                with client.stream("GET", url, follow_redirects=True) as response:
                    response.raise_for_status()
                    data = _read_limited(response, MAX_IMAGE_BYTES)
            else:
                raise ImageGenerationError("生图服务没有返回图片数据或图片地址")
            return data, _validate_image(data)
    except ImageGenerationError:
        raise
    except httpx.TimeoutException:
        raise ImageGenerationError("生图服务请求超时，请稍后重试", 504) from None
    except httpx.HTTPStatusError as exc:
        raise ImageGenerationError(f"生图服务请求失败（HTTP {exc.response.status_code}）") from None
    except (httpx.RequestError, ValueError):
        raise ImageGenerationError("无法连接生图服务或下载生成的图片") from None
