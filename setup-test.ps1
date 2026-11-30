# Windows host setup for the Omnibus test checkout. Run .\deploy-test.ps1 to apply.
[CmdletBinding()]
param()

function Get-SetupValue($Text, $Name) {
    $match = [regex]::Match([string]$Text, "(?m)^[ \t]*$Name[ \t]*=[ \t]*([^\r\n]*)")
    $value = $match.Groups[1].Value.Trim()
    if ($value -match "^'((?:\\'|[^'])*)'\s*(?:#.*)?$") { return $Matches[1].Replace("\'", "'") }
    if ($value -match '^"(.*)"\s*(?:#.*)?$') { return $Matches[1] }
    return ($value -replace '\s+#.*$', '').TrimEnd()
}

function Set-SetupValue($Text, $Name, $Encoded) {
    $line = "$Name=$Encoded"
    $pattern = [regex]"(?m)^[ \t]*$Name[ \t]*=[^\r\n]*"
    if ($pattern.Matches($Text).Count -gt 1) { throw "Multiple definitions of $Name. Resolve them in .env.test first." }
    if ($pattern.IsMatch($Text)) { return $pattern.Replace($Text, { param($m) $line }) }
    return $Text.TrimEnd([char[]]"`r`n") + [Environment]::NewLine + $line + [Environment]::NewLine
}

function Save-TestSetup($Root, $Original, $Values) {
    $target = Join-Path $Root '.env.test'
    $exists = [IO.File]::Exists($target)
    if ($exists -ne ($null -ne $Original) -or ($exists -and [IO.File]::ReadAllText($target) -cne $Original)) {
        throw 'The settings changed while setup was open. Reopen setup to use the latest values.'
    }
    $text = if ($exists) { $Original } else { [IO.File]::ReadAllText((Join-Path $Root 'env-test.example')) }
    $keys = 'PORT','OMNIBUS_URL','COMICS_HOST_PATH','AUDIOBOOKS_HOST_PATH','BOOKS_SAB_HOST_DIR','BOOKS_QBT_HOST_DIR'
    foreach ($name in $keys) {
        $v = ([string]$Values[$name]).Trim()
        if (!$v -or $v -match '[\r\n\x00]') { throw "Enter a value for $name." }
        if ($name -eq 'PORT') {
            $portNumber = 0
            if (![int]::TryParse($v, [ref]$portNumber) -or $portNumber -lt 1 -or $portNumber -gt 65535 -or $portNumber -eq 9810) { throw 'Choose a port from 1 to 65535 other than live port 9810.' }
            $encoded = [string]$portNumber
        } elseif ($name -eq 'OMNIBUS_URL') {
            $uri = $null
            if (![uri]::TryCreate($v, 'Absolute', [ref]$uri) -or $uri.Scheme -notin 'http','https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) { throw 'Enter an HTTP or HTTPS address for the test instance.' }
            $encoded = "'" + $v.Replace("'","\'") + "'"
        } else {
            $v = $v.Replace('\','/')
            $localDefault = ($name -eq 'BOOKS_SAB_HOST_DIR' -and $v -eq './_test-data/incoming/sab') -or
                            ($name -eq 'BOOKS_QBT_HOST_DIR' -and $v -eq './_test-data/incoming/qbt')
            $resolved = if ([IO.Path]::IsPathRooted($v)) { $v } else { Join-Path $Root $v }
            if (!$localDefault -and !(Test-Path -LiteralPath $resolved -PathType Container)) { throw "Folder unavailable for $name. Choose an existing Windows folder." }
            $encoded = "'" + $v.Replace("'","\'") + "'"
        }
        $text = Set-SetupValue $text $name $encoded
    }
    foreach ($name in 'OMNIBUS_SECRET','JWT_SECRET') {
        if (Get-SetupValue $text $name) { continue }
        if (Test-Path -LiteralPath (Join-Path $Root '_test-data/omnibus.db')) { throw "Restore the original $name before configuring this existing test database." }
        $bytes = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $text = Set-SetupValue $text $name ([BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant())
    }
    $temp = Join-Path $Root ('.env.test.' + [guid]::NewGuid() + '.tmp')
    try {
        [IO.File]::WriteAllText($temp,$text,(New-Object Text.UTF8Encoding($false)))
        if ($exists) {
            if ([IO.File]::ReadAllText($target) -cne $Original) { throw 'Settings changed. Reopen setup and try again.' }
            [IO.File]::Replace($temp,$target,[NullString]::Value)
        } else { [IO.File]::Move($temp,$target) }
    } finally { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
}

if ($MyInvocation.InvocationName -eq '.') { return }
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$root = $PSScriptRoot
$target = Join-Path $root '.env.test'
$original = if ([IO.File]::Exists($target)) { [IO.File]::ReadAllText($target) } else { $null }
$initial = if ($null -ne $original) { $original } else { [IO.File]::ReadAllText((Join-Path $root 'env-test.example')) }
$steps = @(
    @{ Title='Instance'; Help='Choose the local port and the address you use to open Omnibus.'; Keys=@('PORT','OMNIBUS_URL') }
    @{ Title='Libraries'; Help='Comics and audiobooks open read-only. The writable Books copy is always _test-data\books-library in this checkout.'; Keys=@('COMICS_HOST_PATH','AUDIOBOOKS_HOST_PATH') }
    @{ Title='Completed ebooks'; Help='Choose the Windows folders that contain the completed files for each client, or keep the test defaults.'; Keys=@('BOOKS_SAB_HOST_DIR','BOOKS_QBT_HOST_DIR') }
    @{ Title='Review'; Help='Save these host settings to .env.test. Run deploy-test.ps1 when ready, then open Settings > Setup for service credentials.'; Keys=@() }
)
$labels = [ordered]@{PORT='Test port';OMNIBUS_URL='Omnibus URL';COMICS_HOST_PATH='Comics library';AUDIOBOOKS_HOST_PATH='Audiobooks library';BOOKS_SAB_HOST_DIR='SABnzbd completed ebooks';BOOKS_QBT_HOST_DIR='qBittorrent completed ebooks'}
$defaults = @{PORT='9811';OMNIBUS_URL='http://localhost:9811';BOOKS_SAB_HOST_DIR='./_test-data/incoming/sab';BOOKS_QBT_HOST_DIR='./_test-data/incoming/qbt'}
$values = @{}
foreach ($key in $labels.Keys) {
    $values[$key] = Get-SetupValue $initial $key
    if (!$values[$key]) { $values[$key] = $defaults[$key] }
}
$index = 0
while ($index -lt $steps.Count) {
    $step = $steps[$index]
    $form = New-Object Windows.Forms.Form
    try {
        $form.Text = "Omnibus test setup  |  $($index + 1) of $($steps.Count)"
        $form.ClientSize = New-Object Drawing.Size(650,370)
        $form.FormBorderStyle = 'FixedDialog'
        $form.MaximizeBox = $false
        $form.StartPosition = 'CenterScreen'
        $form.Font = New-Object Drawing.Font('Segoe UI',10)
        $form.AutoScaleMode = 'Font'
        $heading = New-Object Windows.Forms.Label
        $heading.SetBounds(20,15,605,35)
        $heading.Text = $step.Title
        $heading.Font = New-Object Drawing.Font('Segoe UI',15,[Drawing.FontStyle]::Bold)
        $form.Controls.Add($heading)
        $hint = New-Object Windows.Forms.Label
        $hint.SetBounds(20,54,605,52)
        $hint.Text = $step.Help
        $form.Controls.Add($hint)
        $inputs = @{}
        $y = 111
        foreach ($key in $step.Keys) {
            $label = New-Object Windows.Forms.Label
            $label.SetBounds(20,$y,600,24)
            $label.Text = $labels[$key]
            $form.Controls.Add($label)
            $box = New-Object Windows.Forms.TextBox
            $box.SetBounds(20,($y+25),505,30)
            $box.Text = $values[$key]
            $form.Controls.Add($box)
            $inputs[$key] = $box
            if ($index -in 1,2) {
                $browse = New-Object Windows.Forms.Button
                $browse.SetBounds(530,($y+24),95,30)
                $browse.Text = 'Browse...'
                $browse.Tag = $box
                $browse.Add_Click({ param($sender,$eventArgs)
                    $picker = New-Object Windows.Forms.FolderBrowserDialog
                    try {
                        $picker.SelectedPath = $sender.Tag.Text
                        if ($picker.ShowDialog() -eq 'OK') { $sender.Tag.Text = $picker.SelectedPath }
                    } finally { $picker.Dispose() }
                })
                $form.Controls.Add($browse)
            }
            $y += 78
        }
        if ($index -eq 3) {
            $review = New-Object Windows.Forms.TextBox
            $review.SetBounds(20,110,605,185)
            $review.Multiline = $true
            $review.ReadOnly = $true
            $review.ScrollBars = 'Vertical'
            $review.Lines = @(foreach ($key in $labels.Keys) { "$($labels[$key])    $($values[$key])" }; "Books library    $(Join-Path $root '_test-data\books-library')")
            if (!(Test-Path -LiteralPath (Join-Path $root '_test-data/books-library') -PathType Container)) {
                $review.AppendText([Environment]::NewLine + 'Books copy missing. Prepare the test Books folder before deploying.')
            }
            $form.Controls.Add($review)
        }
        foreach ($buttonName in 'Cancel','Back','Next') {
            $b = New-Object Windows.Forms.Button
            $x = @{Cancel=20;Back=419;Next=528}[$buttonName]
            $b.SetBounds($x,315,98,35)
            $b.Text = if ($buttonName -eq 'Next' -and $index -eq 3) { 'Save' } else { $buttonName }
            $b.DialogResult = @{Cancel='Cancel';Back='Retry';Next='OK'}[$buttonName]
            $b.Enabled = $buttonName -ne 'Back' -or $index -gt 0
            $form.Controls.Add($b)
            if ($buttonName -eq 'Next') { $form.AcceptButton = $b }
            if ($buttonName -eq 'Cancel') { $form.CancelButton = $b }
        }
        $result = $form.ShowDialog()
        if ($result -eq 'Cancel') { break }
        $oldPort = $values.PORT
        foreach ($key in $inputs.Keys) { $values[$key] = $inputs[$key].Text.Trim() }
        if ($index -eq 0 -and $values.OMNIBUS_URL -eq "http://localhost:$oldPort") { $values.OMNIBUS_URL = "http://localhost:$($values.PORT)" }
        if ($result -eq 'Retry') { $index--; continue }
        if ($index -eq 3) {
            try { Save-TestSetup $root $original $values }
            catch { [void][Windows.Forms.MessageBox]::Show($_.Exception.Message,'Host setup'); continue }
            [void][Windows.Forms.MessageBox]::Show('Settings saved. Run .\deploy-test.ps1 to apply them.','Omnibus test setup')
        }
        $index++
    } finally { $form.Dispose() }
}
