"""Strategic options across the portfolio (profiles round, Dec 2026, C2).

    GET /api/strategy/options?team_id=    services/strategy_options.py

Every started category with the levers the team has worked on (status,
applies, impact, ease, chosen), its owner, spend and savings potential, and
its open and overdue actions. Rights: `strategy.view`; money only with
`costing.view`. Read only.
"""
import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.routers.auth import get_current_user
from app.services import strategy_options

router = APIRouter()


@router.get("/options")
def options(team_id: uuid.UUID, db: Session = Depends(get_db),
            current_user: User = Depends(get_current_user)):
    return strategy_options.build(db, current_user, team_id)
