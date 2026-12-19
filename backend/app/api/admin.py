from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import User
from ..schemas import ScanStatus, ScanSummary
from ..security import get_current_user
from ..services.importer import scan, scan_status, start_background_scan

router = APIRouter(prefix="/admin", tags=["admin"])


@router.post("/scan-media", response_model=ScanSummary)
def scan_media(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    return ScanSummary(**scan(db))


@router.post("/scan-media/async", response_model=ScanStatus)
def scan_media_async(_: User = Depends(get_current_user)):
    """Preferred for real material: remuxing multi-GB files outruns HTTP."""
    return ScanStatus(**start_background_scan())


@router.get("/scan-status", response_model=ScanStatus)
def get_scan_status(_: User = Depends(get_current_user)):
    return ScanStatus(**scan_status())
