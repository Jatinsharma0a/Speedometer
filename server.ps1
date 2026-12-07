param(
  [int]$Port = 8787
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

$listener = [System.Net.HttpListener]::new()
$prefix = "http://localhost:$Port/"
$listener.Prefixes.Add($prefix)
$listener.Start()

Write-Host "Speedometer server running at $prefix" -ForegroundColor Cyan
Write-Host "Press Ctrl+C to stop." -ForegroundColor DarkGray

# Pre-build a 1 MB reusable random payload buffer for /api/download
$chunkSize = 1048576
$randomChunk = [byte[]]::new($chunkSize)
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($randomChunk)

$mimeTypes = @{
  '.html' = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'application/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.svg'  = 'image/svg+xml'
  '.png'  = 'image/png'
  '.ico'  = 'image/x-icon'
}

try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $req = $ctx.Request
    $res = $ctx.Response

    try {
      $path = $req.Url.AbsolutePath
      $res.Headers.Add('Cache-Control', 'no-store, no-cache, must-revalidate')

      if ($path -eq '/api/ping') {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes('pong')
        $res.StatusCode = 200
        $res.ContentType = 'text/plain'
        $res.ContentLength64 = $bytes.Length
        $res.OutputStream.Write($bytes, 0, $bytes.Length)
      }
      elseif ($path -eq '/api/download') {
        $requested = 1048576
        $qBytes = $req.QueryString['bytes']
        if ($qBytes -and [long]::TryParse($qBytes, [ref]$requested)) {
          $requested = [Math]::Max(0, [Math]::Min($requested, 52428800))
        }
        $res.StatusCode = 200
        $res.ContentType = 'application/octet-stream'
        $res.ContentLength64 = $requested
        $remaining = $requested
        while ($remaining -gt 0) {
          $toWrite = [int][Math]::Min($remaining, $chunkSize)
          $res.OutputStream.Write($randomChunk, 0, $toWrite)
          $remaining -= $toWrite
        }
      }
      elseif ($path -eq '/api/upload') {
        $buf = [byte[]]::new(65536)
        $total = 0L
        while (($read = $req.InputStream.Read($buf, 0, $buf.Length)) -gt 0) {
          $total += $read
        }
        $payload = [System.Text.Encoding]::UTF8.GetBytes("{`"received`":$total}")
        $res.StatusCode = 200
        $res.ContentType = 'application/json'
        $res.ContentLength64 = $payload.Length
        $res.OutputStream.Write($payload, 0, $payload.Length)
      }
      else {
        if ($path -eq '/') { $path = '/index.html' }
        $relPath = $path.TrimStart('/').Replace('/', '\')
        $fullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $relPath))

        if (-not $fullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $fullPath -PathType Leaf)) {
          $res.StatusCode = 404
          $msg = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
          $res.OutputStream.Write($msg, 0, $msg.Length)
        }
        else {
          $ext = [System.IO.Path]::GetExtension($fullPath).ToLowerInvariant()
          $res.ContentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { 'application/octet-stream' }
          $fileBytes = [System.IO.File]::ReadAllBytes($fullPath)
          $res.StatusCode = 200
          $res.ContentLength64 = $fileBytes.Length
          $res.OutputStream.Write($fileBytes, 0, $fileBytes.Length)
        }
      }
    }
    catch {
      # Client may abort stream early during speed tests; ignore broken pipe errors
    }
    finally {
      try { $res.OutputStream.Close() } catch {}
      try { $res.Close() } catch {}
    }
  }
}
finally {
  $listener.Stop()
  $listener.Close()
}
