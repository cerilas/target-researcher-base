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

// Bundle local-sync into ~/.gaun-target-agent/ outside macOS TCC-protected ~/Downloads
const agentDir = path.join(os.homedir(), ".gaun-target-agent");
fs.mkdirSync(agentDir, { recursive: true });
const bundledScript = path.join(agentDir, "local-agent.cjs");
const esbuildBin = path.join(projectDir, "node_modules", ".bin", "esbuild");
const sourceScript = path.join(projectDir, "scripts", "local-sync.ts");

execFileSync(
  esbuildBin,
  [
    sourceScript,
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--target=node20",
    `--outfile=${bundledScript}`,
  ],
  { stdio: "inherit" }
);

const logDir = path.join(os.homedir(), "Library", "Logs");
fs.mkdirSync(logDir, { recursive: true });
const outLog = path.join(logDir, "gaun-target-local-agent.log");

if (process.platform === "darwin") {
  const label = "com.gaun.target.local-sync";
  const plistDir = path.join(os.homedir(), "Library", "LaunchAgents");
  fs.mkdirSync(plistDir, { recursive: true });
  const plistPath = path.join(plistDir, `${label}.plist`);

  const envVars: Record<string, string> = {
    PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`,
    REMOTE_PANEL_URL: remoteUrl,
  };
  if (password) {
    envVars.REMOTE_ADMIN_PASSWORD = password;
  }

  const envXml = Object.entries(envVars)
    .map(([k, v]) => `    <key>${k}</key>\n    <string>${v}</string>`)
    .join("\n");

  const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>WorkingDirectory</key>
  <string>${agentDir}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${bundledScript}</string>
    <string>--watch</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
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

  // Clear old log before reloading
  fs.writeFileSync(outLog, "", "utf-8");

  try {
    execFileSync("launchctl", ["unload", plistPath], { stdio: "ignore" });
  } catch {
    // ignore
  }
  execFileSync("launchctl", ["load", "-w", plistPath], { stdio: "inherit" });

  console.log(`
✅ Tam otomatik Türkiye AKBİS Arka Plan Ajanı kuruldu ve başlatıldı!
- Hedef Canlı Panel : ${remoteUrl}
- Ajan Dosyası      : ${bundledScript}
- MacOS Servis      : ${plistPath}
- Log Dosyası       : ${outLog}
`);
} else {
  console.log(`
Ajan derlendi (${bundledScript}). Başlatmak için:
  REMOTE_PANEL_URL=${remoteUrl} node ${bundledScript} --watch
`);
}
