from datetime import datetime
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field


class CategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    sort_order: int = 0
    enabled: bool = True


class CategoryPatch(BaseModel):
    name: str | None = None
    description: str | None = None
    sort_order: int | None = None
    enabled: bool | None = None


class ProviderIn(BaseModel):
    template_role: Literal["system", "user"] = "user"
    name: str
    base_url: str
    api_key: str = ""
    model: str = ""
    models: list[str] = Field(default_factory=list)
    enabled: bool = True


class ProviderPatch(BaseModel):
    template_role: Literal["system", "user"] = "user"
    name: str | None = None
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None
    models: list[str] | None = None
    enabled: bool | None = None


class ProfileIn(BaseModel):
    name: str
    system_prompt: str
    temperature: float = 0.2
    max_tokens: int = 1200
    enabled: bool = True


class ProfilePatch(ProfileIn):
    pass


class AssetPatch(BaseModel):
    prompt_text: str | None = None
    category_id: int | None = None


class ReanalyzeIn(BaseModel):
    provider_id: int | None = None
    model_name: str | None = None
    prompt_profile_id: int | None = None


class GenerateImageIn(BaseModel):
    provider_id: int
    model_name: str = Field(min_length=1, max_length=300)
    # 用于检测打开对话框后素材被其他客户端修改，避免生成结果对应错误的提示词。
    prompt_text: str | None = None


class RandomIn(BaseModel):
    category_ids: list[int] = Field(min_length=1)
    count: int = Field(default=1, ge=1, le=100)
    seed: int = 0


class LoginIn(BaseModel):
    username: str
    password: str


class UserIn(BaseModel):
    username: str = Field(min_length=2, max_length=80)
    password: str = Field(min_length=6, max_length=200)
    role: str = "user"
    enabled: bool = True
    category_ids: list[int] = []


class UserPatch(BaseModel):
    username: str | None = None
    password: str | None = Field(default=None, min_length=6, max_length=200)
    role: str | None = None
    enabled: bool | None = None
    category_ids: list[int] | None = None


class SettingsPatch(BaseModel):
    comfyui_api_key: str = Field(min_length=1, max_length=500)


class ComfyApiKeyIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    key: str = Field(default="", max_length=500)
    enabled: bool = True
    category_ids: list[int] = Field(default_factory=list)


class ComfyApiKeyPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    key: str | None = Field(default=None, max_length=500)
    enabled: bool | None = None
    category_ids: list[int] | None = None


class AssetBatchIn(BaseModel):
    asset_ids: list[int] = Field(min_length=1, max_length=500)
    action: Literal["move", "delete"]
    category_id: int | None = None
