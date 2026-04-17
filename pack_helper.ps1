# Contrary PDF — Pack helper
# Creates a clean zip for Chrome Web Store upload

$zipFile = "contrary-pdf.zip"
$tempDir = Join-Path $env:TEMP ("contrary-pdf-" + (Get-Random))

# Create temp directory
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

# Copy required files
Copy-Item "manifest.json" $tempDir -Force
Copy-Item "background.js" $tempDir -Force
if (Test-Path "README.md") { Copy-Item "README.md" $tempDir -Force }

# Copy directories
Copy-Item "src" (Join-Path $tempDir "src") -Recurse -Force
Copy-Item "lib" (Join-Path $tempDir "lib") -Recurse -Force
Copy-Item "assets" (Join-Path $tempDir "assets") -Recurse -Force

# Remove junk files
Get-ChildItem $tempDir -Recurse -Include "*.map","*.log",".DS_Store","Thumbs.db","desktop.ini" |
    Remove-Item -Force -ErrorAction SilentlyContinue

# Create zip
if (Test-Path $zipFile) { Remove-Item $zipFile -Force }
Compress-Archive -Path (Join-Path $tempDir "*") -DestinationPath $zipFile -Force

# Cleanup
Remove-Item $tempDir -Recurse -Force

# Report
$info = Get-Item $zipFile
$entries = [IO.Compression.ZipFile]::OpenRead($zipFile)
$count = $entries.Entries.Count
$entries.Dispose()
Write-Host "   $count files, $([math]::Round($info.Length / 1KB, 1)) KB"
