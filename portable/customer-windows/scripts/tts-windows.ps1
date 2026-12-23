param(
    [Parameter(Mandatory=$true)][string] $OutputPath,
    [Parameter(Mandatory=$true)][string] $Culture
)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$text = [Console]::In.ReadToEnd()
Add-Type -AssemblyName System.Speech
$voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    $language = [Globalization.CultureInfo]::GetCultureInfo($Culture).TwoLetterISOLanguageName
    $installed = $voice.GetInstalledVoices() | Where-Object {
        $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $language
    } | Sort-Object { $_.VoiceInfo.Culture.Name -ne $Culture } | Select-Object -First 1
    if (!$installed) {
        throw "Windows speech voice for $Culture is unavailable. Add the language speech feature in Windows Settings."
    }
    $voice.SelectVoice($installed.VoiceInfo.Name)
    $voice.SetOutputToWaveFile($OutputPath)
    $voice.Speak($text)
} finally { $voice.Dispose() }
