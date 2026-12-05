import fs from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {constants} from 'node:os';

const transientRenameCodes=new Set(['EACCES','EBUSY','EPERM']);
const errorCodes=new Set([...Object.keys(constants.errno),'UNKNOWN']);
const stages=new Set(['serialize','mkdir','open','write','close','rename','persist']);
const names=new Set(['Error','TypeError','RangeError','SyntaxError','SystemError']);
const syscalls=new Set(['mkdir','open','write','close','rename']);
const retryDelays=[20,40,80,100]; // At most 240ms; synchronous callers must wait for commit.
const waitWord=new Int32Array(new SharedArrayBuffer(4));
const waitSync=ms=>Atomics.wait(waitWord,0,0,ms);

// Error messages and stacks can contain a credential, private JSON or a path.
// Carry only controlled diagnostic fields across the persistence boundary.
export function persistenceFailure(error){
  return {
    stage:stages.has(error?.stage)?error.stage:'persist',
    code:errorCodes.has(error?.code)?error.code:'UNKNOWN',
    attempts:Number.isSafeInteger(error?.attempts)&&error.attempts>=0&&error.attempts<=retryDelays.length+1?error.attempts:0,
    tempRetained:error?.tempRetained===true,
  };
}
export function persistenceCause(error){
  const source=error?.cause||error;
  const cause=new Error('Fish runtime persistence failed');
  cause.name=names.has(source?.name)?source.name:'Error';
  cause.code=errorCodes.has(error?.code)?error.code:errorCodes.has(source?.code)?source.code:'UNKNOWN';
  if(syscalls.has(source?.syscall))cause.syscall=source.syscall;
  return cause;
}

export function writeRuntimeJsonSync(file,value,{io=fs,platform=process.platform,wait=waitSync,nonce=randomUUID}={}){
  let stage='serialize',temporary,fd,created=false,attempts=0;
  try{
    const json=JSON.stringify(value,null,2);
    if(typeof json!=='string')throw new TypeError('Runtime must serialize to JSON');
    const bytes=json+'\n';
    stage='mkdir';io.mkdirSync(dirname(file),{recursive:true});
    temporary=file+'.'+nonce()+'.tmp';
    stage='open';fd=io.openSync(temporary,'wx',0o600);created=true;
    stage='write';io.writeFileSync(fd,bytes,'utf8');
    stage='close';io.closeSync(fd);fd=undefined;
    stage='rename';
    for(;;){
      attempts++;
      try{io.renameSync(temporary,file);return;}
      catch(error){
        if(platform!=='win32'||!transientRenameCodes.has(error?.code)||attempts>retryDelays.length)throw error;
        wait(retryDelays[attempts-1]);
      }
    }
  }catch(error){
    if(fd!==undefined)try{io.closeSync(fd);}catch{}
    let tempRetained=false;
    if(created)try{tempRetained=io.existsSync(temporary);}catch{}
    const failure=new Error('Fish runtime persistence failed',{cause:persistenceCause(error)});
    Object.assign(failure,{stage,code:errorCodes.has(error?.code)?error.code:'UNKNOWN',attempts,tempRetained});
    // A failed unique temporary contains a real draft, so retain it for recovery.
    // Never unlink the canonical file or any legacy/other writer's temporary.
    throw failure;
  }
}
