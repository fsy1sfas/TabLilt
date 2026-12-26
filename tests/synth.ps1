# Offline synthetic voice fixtures for reproducible Windows tests. No mic access.
param(
  [string]$List = (Join-Path $PSScriptRoot 'utterances.json'),
  [string]$Out = (Join-Path $PSScriptRoot '..\.work\qa\speech'),
  [int[]]$Voices = @(0, 1, 2),
  [int[]]$Rates = @(1),
  [int]$Count = 1000
)
$ErrorActionPreference = 'Stop'
$phrases = @(Get-Content -Raw -LiteralPath $List -Encoding UTF8 | ConvertFrom-Json)
$synth = New-Object -ComObject SAPI.SpVoice
$category = New-Object -ComObject SAPI.SpObjectTokenCategory
$category.SetId('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech_OneCore\Voices', $false)
$available = @($category.EnumerateTokens() | Where-Object { $_.GetDescription() -match 'Chinese' })
if ($available.Length -eq 0) { $available = @($synth.GetVoices() | Where-Object { $_.GetDescription() -match 'Chinese' }) }
if ($available.Length -eq 0) { throw 'No offline Chinese voices were found.' }
$Out = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($Out)).FullName
$index = [Collections.Generic.List[object]]::new()
foreach ($v in $Voices) {
  if ($v -ge $available.Length) { continue }
  $synth.Voice = $available[$v]
  foreach ($rate in $Rates) {
    $synth.Rate = $rate
    $voiceName = $synth.Voice.GetDescription()
    Write-Output "Voice $v @ $rate = $voiceName"
    for ($n=0; $n -lt [Math]::Min($Count,$phrases.Length); $n++) {
      $label = 'zh-{0}-{1}-{2:000}' -f $v,$rate,$n
      $target = Join-Path $Out ($label+'.wav')
      if (-not (Test-Path -LiteralPath $target)) {
        $stream = New-Object -ComObject SAPI.SpFileStream
        $stream.Format.Type=18
        $stream.Open($target,3,$false)
        try {
          $synth.AudioOutputStream=$stream
          [void]$synth.Speak($phrases[$n])
        } finally { $stream.Close() }
      }
      $index.Add([PSCustomObject]@{name=$label; voice=$v; rate=$rate; i=$n; transcript=$phrases[$n]})
    }
  }
}
[IO.File]::WriteAllText((Join-Path $Out 'index.json'),(ConvertTo-Json -InputObject @($index) -Compress),[Text.UTF8Encoding]::new($false))
Write-Output "Saved $($index.Count) examples in $Out."
