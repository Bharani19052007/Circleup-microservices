# Execute from the repo root only after project-owner approval.
[CmdletBinding()]
param([Parameter(Mandatory)][switch]$OwnerApproved)
$ErrorActionPreference = 'Stop'
if (!$OwnerApproved) { throw 'Current owner approval is required.' }
$root = Join-Path $env:LOCALAPPDATA 'CircleUp\Phase13.2.1-Backup'
$id = 'circleup-supabase-pre-notification-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
$path = Join-Path $root $id
if (Test-Path -LiteralPath $path) { throw 'Backup already exists' }
$null = New-Item -ItemType Directory -Path $path
$acl = Get-Acl -LiteralPath $path
$acl.SetAccessRuleProtection($true,$false)
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
Set-Acl -LiteralPath $path -AclObject $acl
if (!(Get-Acl -LiteralPath $path).AreAccessRulesProtected) { throw 'Private directory required' }
try {
    $env:CU_OWNER_BACKUP_APPROVED = 'yes'
    node services/notification-service/ops/backup.mjs $path $id
    if ($LASTEXITCODE) { throw 'Incomplete backup. Do not rely on this archive.' }
} finally {
    Remove-Item Env:CU_OWNER_BACKUP_APPROVED -ErrorAction SilentlyContinue
}
