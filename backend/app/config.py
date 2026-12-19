from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg2://ls100:ls100@db:5432/ls100"
    secret_key: str = "change-me"
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 60 * 24 * 30

    media_source: str = "/media-source"
    recordings_dir: str = "/data/recordings"
    processed_dir: str = "/data/processed"
    # 导出文件里的回链前缀；留空则用请求头推断（反代后 scheme 可能不准）
    public_base_url: str = ""

    bootstrap_user: str = "leo"
    bootstrap_password: str = ""

    segment_seconds: int = 120
    max_upload_mb: int = 50

    # shadowing pass gate + streak protection
    pass_threshold: int = 70
    freeze_max: int = 2
    freeze_cost_xp: int = 200

    # P2: on-demand local Whisper diff worker & optional OpenAI-compatible LLM explainer
    whisper_worker_url: str = "http://host.docker.internal:8302"
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = "gpt-4o-mini"


@lru_cache
def get_settings() -> Settings:
    return Settings()
