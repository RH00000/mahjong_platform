#!/usr/bin/env bash
# Phase 12: one-time setup of the Oracle VM (Ubuntu 24.04). Copy it over and run it there: bash setup.sh
# Safe to run again: every step checks first.
set -euo pipefail

# Docker, from Docker's own install script.
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"

# Oracle's Ubuntu image has its own firewall that only lets SSH in, on top of the cloud's security list.
for port in 80 443; do
  sudo iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 1 -p tcp --dport "$port" -j ACCEPT
done
command -v netfilter-persistent >/dev/null && sudo netfilter-persistent save # keep the rules after a reboot

# 2 GB of swap (disk used as spare memory): the AMD VM has only 1 GB, and without it Linux kills a process when memory runs out.
if [ ! -f /swapfile ]; then
  sudo fallocate -l 2G /swapfile.new
  sudo chmod 600 /swapfile.new
  sudo mkswap /swapfile.new
  sudo mv /swapfile.new /swapfile # only a finished file gets the name, so a run that died halfway is redone
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null # back on after a reboot
swapon --show=NAME --noheadings | grep -qx /swapfile || sudo swapon /swapfile

# The database password: made here, kept only on this machine.
mkdir -p ~/mahjong
if [ ! -f ~/mahjong/.env ]; then
  echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" > ~/mahjong/.env
  chmod 600 ~/mahjong/.env
fi

echo "Done. Log out and back in once, so your user can run docker."
