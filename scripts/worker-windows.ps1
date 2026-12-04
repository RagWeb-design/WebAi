# Lance le worker externe (Chromium) sur un poste Windows. Voir docs/WORKER-EXTERNE.md.
#   .\scripts\worker-windows.ps1            # boucle (Ctrl+C pour arrêter)
#   .\scripts\worker-windows.ps1 -Once      # une seule passe
# Le fichier .env.worker (ignoré par git) contient DATABASE_URL : la chaîne du pooler Supabase pour le rôle app_web. Jamais le rôle postgres.
param([switch]$Once)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$envFile = Join-Path (Get-Location) ".env.worker"
if (-not (Test-Path $envFile)) { throw "Fichier .env.worker introuvable : copiez .env.worker.example et renseignez DATABASE_URL (voir docs/WORKER-EXTERNE.md)." }

# Variables d'infrastructure que le worker refuse (il refuse aussi de démarrer si elles existent) : on les refuse dès ici.
$forbidden = @("VERCEL_TOKEN","SUPABASE_ACCESS_TOKEN","SUPABASE_SERVICE_ROLE_KEY","DATABASE_URL_ADMIN","DATABASE_URL_PRODUCTION","MIGRATE_DATABASE_URL","STRIPE_SECRET_KEY")
Get-Content $envFile | ForEach-Object {
  $line = $_.Trim()
  if ($line -eq "" -or $line.StartsWith("#")) { return }
  $i = $line.IndexOf("=")
  if ($i -lt 1) { return }
  $name = $line.Substring(0, $i).Trim()
  $value = $line.Substring($i + 1).Trim().Trim('"')
  if ($forbidden -contains $name) { throw "Variable interdite dans .env.worker : $name" }
  Set-Item -Path "Env:$name" -Value $value
}
foreach ($name in $forbidden) { if (Test-Path "Env:$name") { throw "Variable interdite présente dans l'environnement : $name" } }

if (-not $env:DATABASE_URL) { throw "DATABASE_URL absente de .env.worker." }
if ($env:DATABASE_URL -match "^postgres(ql)?://(postgres|supabase_admin|service_role)[:.@]") { throw "DATABASE_URL utilise un rôle propriétaire : utilisez app_web." }

# Certificat public de l'autorité Supabase (vérification TLS maintenue).
if (-not $env:DATABASE_SSL_CA) { $env:DATABASE_SSL_CA = Get-Content -Raw (Join-Path (Get-Location) "docs\certs\supabase-root-2021-ca.pem") }
$env:AUDITOR_BROWSER_ENABLED = "true"
$env:BUILDER_BROWSER_ENABLED = "true"

$workerArgs = @("run", "agent:worker")
if ($Once) { $workerArgs += @("--", "--once") }
& npm @workerArgs
