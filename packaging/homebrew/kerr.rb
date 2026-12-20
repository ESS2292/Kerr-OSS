cask "kerr" do
  version "0.1.202-audit.1"
  sha256 :no_check # Replace with exact DMG SHA-256 from SHA256SUMS.txt on macOS release

  url "https://github.com/ESS2292/Kerr-OSS/releases/download/v#{version}/Kerr-#{version}-arm64.dmg"
  name "Kerr"
  desc "Local-first, multi-model AI cockpit and coding-agent control plane"
  homepage "https://github.com/ESS2292/Kerr-OSS"

  app "Kerr.app"

  zap trash: [
    "~/.kerr",
    "~/Library/Application Support/Kerr",
    "~/Library/Preferences/com.kerr.app.plist",
  ]
end
