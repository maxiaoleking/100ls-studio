"""Installed language plugins discovery endpoint."""

from fastapi import APIRouter

from ..plugins import list_plugins

router = APIRouter(prefix="/languages", tags=["languages"])


@router.get("")
def get_languages():
    return list_plugins()
