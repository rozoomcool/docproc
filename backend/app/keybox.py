"""Short-lived, single-use keys for personal AI credentials on a trusted LAN."""

import base64
import json
import time
from threading import Lock

from nacl.exceptions import CryptoError
from nacl.public import Box, PrivateKey, PublicKey
from pydantic import BaseModel, Field, SecretStr

_lock = Lock()
_pending: dict[str, tuple[float, str, PrivateKey]] = {}


def issue(user: str):
    private = PrivateKey.generate()
    public = base64.b64encode(bytes(private.public_key)).decode("ascii")
    with _lock:
        now = time.monotonic()
        while _pending:
            oldest = next(iter(_pending))
            if _pending[oldest][0] > now and len(_pending) < 512:
                break
            del _pending[oldest]
        _pending[public] = (now + 60, user, private)
    return {"recipient": public}


class EncryptedKey(BaseModel):
    recipient: str = Field(max_length=44)
    sender: str = Field(max_length=44)
    nonce: str = Field(max_length=32)
    ciphertext: str = Field(max_length=32768, repr=False)

    def open(self, user: str, action: str, url: str) -> SecretStr:
        with _lock:
            item = _pending.get(self.recipient)
            if not item or item[1] != user or item[0] <= time.monotonic():
                raise ValueError("Срок передачи ключа истёк. Повторите запрос.")
            del _pending[self.recipient]
        try:
            sender = PublicKey(base64.b64decode(self.sender, validate=True))
            data = Box(item[2], sender).decrypt(
                base64.b64decode(self.ciphertext, validate=True),
                base64.b64decode(self.nonce, validate=True),
            )
            payload = json.loads(data)
            if (
                not isinstance(payload, list)
                or len(payload) != 3
                or payload[:2] != [action, url]
                or not isinstance(payload[2], str)
            ):
                raise ValueError
            return SecretStr(payload[2])
        except (ValueError, TypeError, CryptoError, RecursionError):
            raise ValueError(
                "Не удалось расшифровать ключ ИИ. Повторите запрос."
            ) from None
