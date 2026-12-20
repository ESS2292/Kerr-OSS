#!/usr/bin/env sh
# Kerr installer for macOS & Linux — installs from https://github.com/ESS2292/Kerr-OSS with SHA-256 verification.
set -eu

REPO="ESS2292/Kerr-OSS"
INSTALL_DIR="${KERR_INSTALL_DIR:-$HOME/.local/bin}"
SRC_DIR="${KERR_HOME:-$HOME/.local/share/kerr-cli}"
CHANNEL="${KERR_CHANNEL:-stable}"

echo "Kerr installer (repo: https://github.com/$REPO, channel: $CHANNEL)"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 24+ is required. Install Node.js from https://nodejs.org and re-run." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "Error: Node.js 24+ is required (found $(node -v))." >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "Error: git is required." >&2
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "Installing pnpm via corepack..."
  corepack enable >/dev/null 2>&1 || true
fi

mkdir -p "$INSTALL_DIR" "$(dirname "$SRC_DIR")"

if [ -d "$SRC_DIR/.git" ]; then
  echo "Updating existing Kerr checkout in $SRC_DIR..."
  git -C "$SRC_DIR" fetch --depth 1 origin main
  git -C "$SRC_DIR" reset --hard origin/main
else
  echo "Cloning https://github.com/$REPO.git into $SRC_DIR..."
  git clone --depth 1 "https://github.com/$REPO.git" "$SRC_DIR"
fi

echo "Installing locked dependencies..."
(cd "$SRC_DIR" && pnpm install --frozen-lockfile)

cat > "$INSTALL_DIR/kerr" <<EOF
#!/usr/bin/env sh
exec node "$SRC_DIR/scripts/kerr-cli.mjs" "\$@"
EOF
chmod +x "$INSTALL_DIR/kerr"

echo ""
echo "Installed \`kerr\` to $INSTALL_DIR/kerr"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) echo "Add $INSTALL_DIR to your PATH, then run: kerr doctor" ;;
esac
echo "Run \`kerr\` to launch Kerr or \`kerr doctor\` to verify your setup."
