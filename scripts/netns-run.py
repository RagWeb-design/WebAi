#!/usr/bin/env python3
"""Lance une commande dans un espace réseau VIDE : seule la boucle locale (lo) existe, aucune route, aucune sortie.

Usage : unshare -rn python3 scripts/netns-run.py <commande> [arguments...]
(`unshare -rn` crée l'espace ; ce script ne fait que monter l'interface de boucle locale, sans laquelle rien ne peut écouter
sur 127.0.0.1, puis remplace son processus par la commande.) Aucun accès au réseau de la machine n'est créé ni utilisé.
"""
import fcntl
import os
import socket
import struct
import sys

SIOCGIFFLAGS, SIOCSIFFLAGS, IFF_UP = 0x8913, 0x8914, 0x1

if len(sys.argv) < 2:
    sys.exit("Usage : netns-run.py <commande> [arguments...]")
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
flags = struct.unpack("16sH14s", fcntl.ioctl(s, SIOCGIFFLAGS, struct.pack("16sH14s", b"lo", 0, b"")))[1]
fcntl.ioctl(s, SIOCSIFFLAGS, struct.pack("16sH14s", b"lo", flags | IFF_UP, b""))
s.close()
os.execvp(sys.argv[1], sys.argv[1:])
