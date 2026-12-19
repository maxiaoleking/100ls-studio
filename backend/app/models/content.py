from sqlalchemy import BigInteger, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from ..db import Base
from .base import PKMixin, TimestampMixin


class Level(PKMixin, TimestampMixin, Base):
    __tablename__ = "levels"

    order: Mapped[int] = mapped_column(Integer, unique=True)
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str] = mapped_column(Text, default="")
    eta: Mapped[str] = mapped_column(String(64), default="", server_default="")
    preview: Mapped[str] = mapped_column(String(255), default="", server_default="")
    language_code: Mapped[str] = mapped_column(String(16), default="en", server_default="en")

    courses: Mapped[list["Course"]] = relationship(back_populates="level", order_by="Course.order")


class Course(PKMixin, TimestampMixin, Base):
    __tablename__ = "courses"
    __table_args__ = (UniqueConstraint("level_id", "order", name="uq_course_level_order"),)

    level_id: Mapped[int] = mapped_column(ForeignKey("levels.id"), index=True)
    title: Mapped[str] = mapped_column(String(255))
    description: Mapped[str] = mapped_column(Text, default="")
    order: Mapped[int] = mapped_column(Integer, default=0)
    language_code: Mapped[str] = mapped_column(String(16), default="en", server_default="en")
    native_lang: Mapped[str] = mapped_column(String(16), default="zh", server_default="zh")

    level: Mapped[Level] = relationship(back_populates="courses")
    lessons: Mapped[list["Lesson"]] = relationship(back_populates="course", order_by="Lesson.order")


class Lesson(PKMixin, TimestampMixin, Base):
    __tablename__ = "lessons"
    __table_args__ = (UniqueConstraint("course_id", "order", name="uq_lesson_course_order"),)

    course_id: Mapped[int] = mapped_column(ForeignKey("courses.id"), index=True)
    title: Mapped[str] = mapped_column(String(255))
    description: Mapped[str] = mapped_column(Text, default="")
    order: Mapped[int] = mapped_column(Integer, default=0)

    course: Mapped[Course] = relationship(back_populates="lessons")
    media: Mapped[list["Media"]] = relationship(back_populates="lesson")
    sentences: Mapped[list["Sentence"]] = relationship(
        back_populates="lesson", order_by="Sentence.start_ms", cascade="all, delete-orphan"
    )


class Media(PKMixin, TimestampMixin, Base):
    __tablename__ = "media"
    __table_args__ = (UniqueConstraint("source_path", "size_bytes", name="uq_media_path_size"),)

    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id"), index=True, nullable=True)
    kind: Mapped[str] = mapped_column(String(16), index=True)  # video | audio | subtitle
    source_path: Mapped[str] = mapped_column(String(1024), index=True)  # relative to MEDIA_SOURCE
    mime_type: Mapped[str] = mapped_column(String(64), default="")
    size_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    width: Mapped[int | None] = mapped_column(Integer, nullable=True)
    height: Mapped[int | None] = mapped_column(Integer, nullable=True)
    video_codec: Mapped[str | None] = mapped_column(String(32), nullable=True)
    audio_codec: Mapped[str | None] = mapped_column(String(32), nullable=True)
    audio_tracks: Mapped[int] = mapped_column(Integer, default=0)
    sample_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    channels: Mapped[int | None] = mapped_column(Integer, nullable=True)
    subtitle_format: Mapped[str | None] = mapped_column(String(16), nullable=True)
    language: Mapped[str | None] = mapped_column(String(16), nullable=True)
    related_media_id: Mapped[int | None] = mapped_column(ForeignKey("media.id"), nullable=True)
    playback_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    note: Mapped[str] = mapped_column(Text, default="")

    lesson: Mapped[Lesson | None] = relationship(back_populates="media")
    segments: Mapped[list["Segment"]] = relationship(
        back_populates="media", order_by="Segment.order", cascade="all, delete-orphan"
    )


class Segment(PKMixin, TimestampMixin, Base):
    __tablename__ = "segments"
    __table_args__ = (UniqueConstraint("media_id", "order", name="uq_segment_media_order"),)

    media_id: Mapped[int] = mapped_column(ForeignKey("media.id"), index=True)
    order: Mapped[int] = mapped_column(Integer)
    start_ms: Mapped[int] = mapped_column(Integer)
    end_ms: Mapped[int] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(String(255), default="")

    media: Mapped[Media] = relationship(back_populates="segments")
    sentences: Mapped[list["Sentence"]] = relationship(
        back_populates="segment", order_by="Sentence.start_ms", cascade="all, delete-orphan"
    )


class Sentence(PKMixin, TimestampMixin, Base):
    __tablename__ = "sentences"
    __table_args__ = (UniqueConstraint("segment_id", "order", name="uq_sentence_segment_order"),)

    segment_id: Mapped[int] = mapped_column(ForeignKey("segments.id"), index=True)
    lesson_id: Mapped[int] = mapped_column(ForeignKey("lessons.id"), index=True)
    order: Mapped[int] = mapped_column(Integer)
    start_ms: Mapped[int] = mapped_column(Integer, index=True)
    end_ms: Mapped[int] = mapped_column(Integer)
    text_en: Mapped[str] = mapped_column(Text)
    text_zh: Mapped[str | None] = mapped_column(Text, nullable=True)
    reading_hint: Mapped[str | None] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(String(16), default="srt_import")  # srt_import | manual | edited

    segment: Mapped[Segment] = relationship(back_populates="sentences")
    lesson: Mapped[Lesson] = relationship(back_populates="sentences")
