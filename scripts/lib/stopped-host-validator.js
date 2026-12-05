import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {checkedPath} from './context-module-updater.js';

function queryProcesses(executable){
  // The path is an environment value, never part of PowerShell source or a command string.
  const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; $targetExe=$env:THINKSTAR_STOPPED_HOST_EXE; $found=@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.ExecutablePath -and [StringComparer]::OrdinalIgnoreCase.Equals([string]$_.ExecutablePath,$targetExe) }); [Console]::Write([string]$found.Count)"],
    {encoding:'utf8',windowsHide:true,timeout:15000,env:{...process.env,THINKSTAR_STOPPED_HOST_EXE:executable}});
  if(result.error||result.status!==0||!/^\d+$/.test(result.stdout.trim()))throw Error('Stopped host process query failed; no code replaced');
  return Number(result.stdout.trim());
}

export function stoppedHostValidator(executable,{query=queryProcesses}={}){
  if(!path.isAbsolute(executable??'')||path.extname(executable).toLowerCase()!=='.exe')throw Error('Use --stopped-host <absolute existing DeepSeek Harness.exe path>');
  executable=checkedPath(path.parse(executable).root,path.resolve(executable));
  if(!fs.existsSync(executable)||!fs.statSync(executable).isFile())throw Error('Stopped host executable does not exist');
  const before=fs.statSync(executable);
  return async()=>{
    checkedPath(path.parse(executable).root,executable);
    const current=fs.statSync(executable);
    if(!current.isFile()||current.size!==before.size||current.mtimeMs!==before.mtimeMs)throw Error('Stopped host executable changed during update');
    const count=await query(executable);
    if(!Number.isSafeInteger(count)||count<0)throw Error('Stopped host process query failed; no code replaced');
    if(count!==0)throw Error('DSH is still running at the selected executable path; no code replaced');
  };
}
