# Prints a bill on an A4 (or any sheet) printer through its own Windows driver, as text in Courier
# New, with no dialog. A form feed character starts a new sheet. A failure before Windows has the
# job says NOTSENT, which tells the bridge it is safe to send again.
param(
  [Parameter(Mandatory = $true)][string]$Printer,
  [Parameter(Mandatory = $true)][string]$File,
  [double]$FontSize = 10
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$pages = [System.IO.File]::ReadAllText($File, [System.Text.Encoding]::UTF8) -split "`f"
$doc = New-Object System.Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $Printer
if (-not $doc.PrinterSettings.IsValid) { throw "NOTSENT: Printer not found (error 1801)" }
$doc.DocumentName = "PetroPro bill"
# The standard controller prints without the "Printing page 1" window.
$doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
$font = New-Object System.Drawing.Font("Courier New", $FontSize)

$state = @{ Page = 0; Line = 0 }
$doc.add_PrintPage({
  param($sender, $e)
  $lines = $pages[$state.Page] -split "\r?\n"
  $height = $font.GetHeight($e.Graphics)
  $y = $e.MarginBounds.Top
  while ($state.Line -lt $lines.Count -and ($y + $height) -le $e.MarginBounds.Bottom) {
    $e.Graphics.DrawString($lines[$state.Line], $font, [System.Drawing.Brushes]::Black, $e.MarginBounds.Left, $y)
    $y += $height
    $state.Line++
  }
  if ($state.Line -ge $lines.Count) {
    $state.Page++
    $state.Line = 0
  }
  $e.HasMorePages = $state.Page -lt $pages.Count
})

try {
  $doc.Print()
} finally {
  $font.Dispose()
  $doc.Dispose()
}
