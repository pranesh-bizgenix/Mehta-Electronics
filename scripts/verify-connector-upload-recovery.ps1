$ErrorActionPreference='Stop'
$repoRoot=[IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$testRoot=Join-Path $repoRoot '.vercel\acceptance\connector-upload-recovery'
[IO.Directory]::CreateDirectory($testRoot) | Out-Null
$core=[Security.SecurityElement]::Escape((Join-Path $repoRoot 'connectors\tally-windows\TallyConnector.Core\TallyConnector.Core.csproj'))
$source=[Security.SecurityElement]::Escape((Join-Path $repoRoot 'test-support\connector-upload-recovery.cs'))
$project='<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0-windows</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup><ItemGroup><ProjectReference Include="'+$core+'"/><Compile Include="'+$source+'"/></ItemGroup></Project>'
$file=Join-Path $testRoot 'UploadRecovery.csproj'
[IO.File]::WriteAllText($file,$project,(New-Object Text.UTF8Encoding($false)))
# Test executable only; injected transport never opens a socket or installed profile.
& dotnet run --project $file --configuration Release
if($LASTEXITCODE -ne 0){throw 'Connector upload recovery verification failed.'}
