import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
let remoteUrl = "";
let password = "";

for (const a of args) {
  if (a.startsWith("--remote=")) {
    remoteUrl = a.slice("--remote=".length).trim();
  } else if (a.startsWith("--password=")) {
    password = a.slice("--password=".length).trim();
  } else if (!a.startsWith("-") && !remoteUrl) {
    remoteUrl = a.trim();
  }
}

remoteUrl = remoteUrl.replace(/\/+$/, "");
if (!remoteUrl || !/^https?:\/\//i.test(remoteUrl)) {
  console.error(`
Kullanım:
  npm run setup-local-agent -- https://CANLI-RAILWAY-ADRESINIZ.up.railway.app

(Canlı panelde parola varsa ek olarak --password=PAROLA yazın)
`);
  process.exit(1);
}

const projectDir = process.cwd();
const envPath = path.join(projectDir, ".env");

// Update or append REMOTE_PANEL_URL & REMOTE_ADMIN_PASSWORD in .env
let envContent = fs.existsSync(envPath)
  ? fs.readFileSync(envPath, "utf-8")
  : "";

const upsertEnv = (content: string, key: string, value: string): string => {
  const regex = new RegExp(`^${key}=.*$`, "m");
  if (regex.test(content)) {
    return content.replace(regex, `${key}=${value}`);
  }
  const suffix = content.endsWith("\n") || content === "" ? "" : "\n";
  return `${content}${suffix}${key}=${value}\n`;
};

envContent = upsertEnv(envContent, "REMOTE_PANEL_URL", remoteUrl);
if (password) {
  envContent = upsertEnv(envContent, "REMOTE_ADMIN_PASSWORD", password);
}
fs.writeFileSync(envPath, envContent, "utf-8");

const tsxBin = path.join(projectDir, "node_modules", ".bin", "tsx");
const scriptPath = path.join(projectDir, "scripts", "local-sync.ts");
const logDir = path.join(os.homedir(), "Library", "Logs");
fs.mkdirSync(logDir, { recursive: true });
const outLog = path.join(logDir, "gaun-target-local-agent.log");

if (process.platform === "darwin") {
  const label = "com.gaun.target.local-sync";
  const plistDir = path.join(os.homedir(), "Library", "LaunchAgents");
  fs.mkdirSync(plistDir, { recursive: true });
  const plistPath = path.join(plistDir, `${label}.plist`);

  const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>WorkingDirectory</key>
  <string>${projectDir}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${tsxBin}</string>
    <string>${scriptPath}</string>
    <string>--watch</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${path.dirname(process.execPath)}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${outLog}</string>
  <key>StandardErrorPath</key>
  <string>${outLog}</string>
</dict>
</plist>
`;
  fs.writeFileSync(plistPath, plistXml, "utf-8");

  try {
    execFileSync("launchctl", ["unload", plistPath], { stdio: "ignore" });
  } catch {
    // ignore if not previously loaded
  }
  execFileSync("launchctl", ["load", "-w", plistPath], { stdio: "inherit" });

  console.log(`
✅ Tam otomatik Türkiye AKBİS Arka Plan Ajanı kuruldu ve başlatıldı!
- Hedef Canlı Panel : ${remoteUrl}
- MacOS Servis      : ${plistPath}
- Log Dosyası       : ${outLog}

Artık terminalde hiçbir komut çalıştırmanıza gerek yok:
1. Canlı web panelinizden (+ Akademisyen Ekle) herhangi bir AKBİS linkini ekleyin.
2. Mac'iniz arka planda 8 saniyede bir kontrol edip linki otomatik çekecek ve canlı panelinizi güncelleyecektir.
3. Bilgisayarınızı yeniden başlatsanız bile servis otomatik çalışmaya devam eder.
`);
} else {
  console.log(`
.env güncellendi (REMOTE_PANEL_URL=${remoteUrl}).
Arka plan ajanını başlatmak için şu komutu çalıştırın:
  npm run local-agent
`);
}
