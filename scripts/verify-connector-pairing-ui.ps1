param(
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-z0-9][a-z0-9-]{0,100}$')][string]$InstalledProfile,
 [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference='Stop'
if(-not [IO.Path]::IsPathRooted($OutputDirectory)){throw 'Use an absolute evidence directory.'}
$service='BizgenixTallyConnector-'+$InstalledProfile
$before=Get-CimInstance Win32_Service -Filter "Name='$service'"
if(-not $before -or $before.State -ne 'Running'){throw 'A running existing reader is required; this test never installs or starts one.'}
$repoRoot=[IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$testRoot=Join-Path $repoRoot '.vercel\acceptance\connector-pairing-ui'
[IO.Directory]::CreateDirectory($testRoot)|Out-Null
$projectReference=[Security.SecurityElement]::Escape((Join-Path $repoRoot 'connectors\tally-windows\TallyConnector.Setup\TallyConnector.Setup.csproj'))
$source=[Security.SecurityElement]::Escape((Join-Path $repoRoot 'test-support\connector-pairing-ui.cs'))
$project='<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0-windows</TargetFramework><UseWindowsForms>true</UseWindowsForms><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup><ProjectReference Include="'+$projectReference+'"/><Compile Include="'+$source+'"/></ItemGroup></Project>'
$file=Join-Path $testRoot 'PairingUi.csproj'
[IO.File]::WriteAllText($file,$project,(New-Object Text.UTF8Encoding($false)))
$artifactRoot='D:\Mehta-ControlDesk-Cache\connector-builds\pairing-ui-artifacts'
& dotnet build $file --configuration Release --artifacts-path $artifactRoot -p:SkipServiceBundle=true
if($LASTEXITCODE -ne 0){throw 'Connector pairing UI build failed.'}
$runner=Join-Path $artifactRoot 'bin\PairingUi\release\PairingUi.dll'
if(-not (Test-Path -LiteralPath $runner)){throw 'Compiled pairing UI verifier was not produced.'}
& dotnet $runner $InstalledProfile $OutputDirectory
if($LASTEXITCODE -ne 0){throw 'Connector pairing UI verification failed.'}
$after=Get-CimInstance Win32_Service -Filter "Name='$service'"
if($after.ProcessId -ne $before.ProcessId -or $after.State -ne 'Running'){throw 'Reader process changed during the captured UI verification.'}
Write-Output 'PASS existing Windows reader stayed running with the same process ID'
