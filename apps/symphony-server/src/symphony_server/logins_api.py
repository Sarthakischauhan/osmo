"""The saved-logins API: list and remove the user's saved logins, and answer the browser widget's offer to save one.

No route ever returns or takes a password: a login gets in only from the user's own sign-in (the offer answered
here) or Chrome's CSV export imported on the command line (`python -m symphony_server.logins import-chrome`).
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict

from symphony_server.browser.sessions import BrowserSessions
from symphony_server.logins import LoginError, LoginStore, SavedLogin


class LoginList(BaseModel):
    store: str
    logins: list[SavedLogin]


class OfferAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    save: bool


class OfferResult(BaseModel):
    result: str


def logins_router(store: LoginStore, browsers: BrowserSessions) -> APIRouter:
    router = APIRouter(prefix="/api/logins", tags=["logins"])

    @router.get("")
    async def list_logins() -> LoginList:
        return LoginList(store=store.label, logins=store.all())

    @router.delete("/{login_id}", status_code=204)
    async def delete_login(login_id: str) -> None:
        try:
            if not store.delete(login_id):
                raise HTTPException(404, "No such login")
        except LoginError as exc:
            raise HTTPException(503, str(exc)) from None

    @router.post("/offers/{offer_id}")
    async def answer_offer(offer_id: str, body: OfferAnswer) -> OfferResult:
        try:
            result = await browsers.answer_offer(offer_id, body.save)
        except LoginError as exc:
            raise HTTPException(503, str(exc)) from None
        if result == "gone":
            raise HTTPException(410, "That offer to save a login has expired")
        return OfferResult(result=result)

    return router
