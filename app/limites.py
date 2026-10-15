"""Límite de peticiones por IP (slowapi), usado en el login."""
from slowapi import Limiter
from slowapi.util import get_remote_address

limiter = Limiter(key_func=get_remote_address)
