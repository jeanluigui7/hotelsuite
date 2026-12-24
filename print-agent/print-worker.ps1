# RIZZOS Print Bridge - persistent print worker (started once by rizzos-print-agent.js).
# Keeps PowerShell and the winspool helper loaded so each job takes milliseconds, not seconds.
#
# Protocol: one command per line on stdin, one answer per line on stdout. Fields are TAB separated
# and text values travel as base64(UTF-8) so any printer name survives the console encoding.
#   PRINT <id> <b64 printer> <b64 file path> <b64 doc name>  ->  <id> OK | <id> ERR <b64 message>
#   LIST  <id>                                               ->  <id> OK <b64 json> | <id> ERR <b64 message>
# ASCII-only on purpose (Windows PowerShell 5.1 reads BOM-less scripts as ANSI).
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RizzosRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool OpenPrinter(string name, out IntPtr h, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern int StartDocPrinter(IntPtr h, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr h, byte[] buf, int count, out int written);

  public static void Send(string printer, byte[] data, string docName) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) {
      int err = Marshal.GetLastWin32Error();
      if (err == 1801) throw new Exception("Impresora no encontrada en Windows: '" + printer + "'");
      throw new Exception("No se pudo abrir la impresora '" + printer + "' (error " + err + ")");
    }
    try {
      DOCINFO di = new DOCINFO();
      di.pDocName = docName;
      di.pDataType = "RAW";
      if (StartDocPrinter(h, 1, di) == 0)
        throw new Exception("No se pudo iniciar el documento (error " + Marshal.GetLastWin32Error() + ")");
      try {
        if (!StartPagePrinter(h)) throw new Exception("No se pudo iniciar la pagina (error " + Marshal.GetLastWin32Error() + ")");
        int written;
        bool ok = WritePrinter(h, data, data.Length, out written);
        EndPagePrinter(h);
        if (!ok || written != data.Length)
          throw new Exception("No se pudo enviar el contenido (error " + Marshal.GetLastWin32Error() + ")");
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
'@

$utf8 = New-Object System.Text.UTF8Encoding($false)
function Decode([string]$b64) { if (-not $b64) { return '' } return $utf8.GetString([Convert]::FromBase64String($b64)) }
function Encode([string]$text) { return [Convert]::ToBase64String($utf8.GetBytes([string]$text)) }
function Reply([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }
function ErrText($err) {
  $e = $err.Exception
  while ($e.InnerException) { $e = $e.InnerException }
  return $e.Message
}

function Get-RizzosPrinter([string]$name) {
  $escaped = $name.Replace('\', '\\').Replace("'", "\'")
  return Get-CimInstance -ClassName Win32_Printer -Filter "Name='$escaped'" -ErrorAction SilentlyContinue
}

Reply 'READY'
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $f = $line.Split("`t")
  $id = if ($f.Length -gt 1) { $f[1] } else { '?' }
  try {
    switch ($f[0]) {
      'PRINT' {
        $printer = Decode $f[2]
        $p = Get-RizzosPrinter $printer
        if (-not $p) { throw "Impresora no encontrada en Windows: '$printer'" }
        if ($p.WorkOffline -or $p.PrinterStatus -eq 7) { throw "La impresora '$printer' esta fuera de linea" }
        $bytes = [System.IO.File]::ReadAllBytes((Decode $f[3]))
        [RizzosRawPrinter]::Send($printer, $bytes, (Decode $f[4]))
        Reply "$id`tOK"
      }
      'LIST' {
        $list = @(Get-CimInstance -ClassName Win32_Printer | ForEach-Object {
          [pscustomobject]@{
            name   = $_.Name
            port   = $_.PortName
            driver = $_.DriverName
            status = $(if ($_.WorkOffline -or $_.PrinterStatus -eq 7) { 'Offline' } elseif ($_.DetectedErrorState -ge 4) { 'Error' } else { 'Normal' })
          }
        })
        $json = ConvertTo-Json -InputObject $list -Compress
        Reply ("$id`tOK`t" + (Encode $json))
      }
      default { throw "Comando desconocido: $($f[0])" }
    }
  } catch {
    Reply ("$id`tERR`t" + (Encode (ErrText $_)))
  }
}
