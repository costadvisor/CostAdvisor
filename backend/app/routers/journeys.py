"""Journey homes (local journeys build, Nov 2026).

One endpoint per journey home. Each assembles, in one call, what that home
shows first; the work lives in one service module per journey so the three
homes can be built side by side:

    GET /api/journeys/home/price-rise?team_id=   services/journey_home_price.py     (J1)
    GET /api/journeys/home/category?team_id=     services/journey_home_category.py  (J2)
    GET /api/journeys/home/market[?team_id=]     services/journey_home_market.py    (J3; works without a team)
    GET /api/journeys/home/events?team_id=[&since=]  services/market_events.py      (market events panel)
"""
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.user import User
from app.routers.auth import get_current_user
from app.services import journey_home_category, journey_home_market, journey_home_price, market_events

router = APIRouter()


@router.get("/home/price-rise")
def price_rise_home(team_id: uuid.UUID, dashboard: bool = True, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    """The Category management home. Monitor reads the same lines with
    dashboard=false and skips the home-only blocks."""
    return journey_home_price.build(db, current_user, team_id, dashboard=dashboard)


@router.get("/home/category")
def category_home(team_id: uuid.UUID, dashboard: bool = True, db: Session = Depends(get_db),
                  current_user: User = Depends(get_current_user)):
    """The Portfolio strategy home. Strategy's Portfolio overview reads the
    same figures with dashboard=false and skips the home-only blocks."""
    return journey_home_category.build(db, current_user, team_id, dashboard=dashboard)


@router.get("/home/market")
def market_home(team_id: uuid.UUID | None = None, db: Session = Depends(get_db),
                current_user: User = Depends(get_current_user)):
    return journey_home_market.build(db, current_user, team_id)


@router.get("/home/events")
def market_events_home(team_id: uuid.UUID, since: datetime | None = None, db: Session = Depends(get_db),
                       current_user: User = Depends(get_current_user)):
    """Market events on the team's products, the panel shared by the Category
    management and Portfolio strategy homes. `since` (ISO datetime) counts the
    events recorded after it."""
    return market_events.market_events(db, current_user, team_id, since=since)
