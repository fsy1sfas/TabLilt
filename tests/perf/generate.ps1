# Generate only synthetic speech. No audio is played and no microphone is used.
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$qa=[IO.Directory]::CreateDirectory((Join-Path $root '.work\qa')).FullName
$cases=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'scenarios.json') -Encoding UTF8 -Raw | ConvertFrom-Json
$script=Join-Path $qa 'utterance-list.json'
$texts=@(foreach($pair in $cases){[string]$pair[0]})
[IO.File]::WriteAllText($script,(ConvertTo-Json -InputObject $texts),[Text.UTF8Encoding]::new($false))
& (Join-Path $root 'tests\synth.ps1') -List $script -Out (Join-Path $qa 'varied') -Voices @(0,1) -Rates @(1,3,-1)
Push-Location -LiteralPath $root
try {
  python (Join-Path $PSScriptRoot 'prepare.py')
  if ($LASTEXITCODE) { throw 'Could not generate the microphone fixture set.' }
} finally {
  Pop-Location
}
