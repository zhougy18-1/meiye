import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { catalog, createWriter, endpoints, priceFor, reservation, testConnection } from './outreachWriter.js';
import { lockPolicy, readPolicy } from './outreachPolicy.js';
import { memberAudit } from './memberAudit.js';

export class SettingsError extends Error {
  constructor(statusCode, message) { super(message); this.statusCode=statusCode; }
}

// Load once on startup. There is deliberately no default key or plaintext fallback.
export function readMaster(path) {
  if (!path || !isAbsolute(path)) return null;
  let fd;
  try {
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=fstatSync(fd);
    if (!stat.isFile() || stat.size>64 || stat.uid!==process.getuid() || (stat.mode & 0o077)) return null;
    const text=readFileSync(fd,'utf8').trim();
    const key=Buffer.from(text,'base64');
    return key.length===32 && key.toString('base64')===text ? key : null;
  } catch { return null; }
  finally { if (fd!==undefined) closeSync(fd); }
}
const aad = row => Buffer.from(JSON.stringify(['M77','AiSettings',1,'v1',row.provider,row.workspace]));
const validKey = key => typeof key==='string' && /^sk-[A-Za-z0-9_-]{16,253}$/.test(key);
function seal(master,row,key) {
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',master,nonce);
  cipher.setAAD(aad(row));
  const data=Buffer.concat([cipher.update(key,'utf8'),cipher.final()]);
  return 'v1.'+Buffer.concat([nonce,cipher.getAuthTag(),data]).toString('base64');
}
function unlock(master,row) {
  if (!master || !row.sealedKey?.startsWith('v1.')) return null;
  try {
    const data=Buffer.from(row.sealedKey.slice(3),'base64');
    if ('v1.'+data.toString('base64')!==row.sealedKey) return null;
    const decipher=createDecipheriv('aes-256-gcm',master,data.subarray(0,12));
    decipher.setAAD(aad(row));
    decipher.setAuthTag(data.subarray(12,28));
    const key=Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8');
    return validKey(key) ? key : null;
  } catch { return null; }
}

const fields=['provider','workspace','model','imageRatio','dailyCents','monthlyCents'];
const rules=['tierMask','intervalDays','replyHours','dailySendLimit'];
const pick=(row,names)=>Object.fromEntries(names.map(name=>[name,row[name]]));
const between=(n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max;
const invalid=()=>{throw new SettingsError(400,'设置参数不正确，请检查供应商、工作空间、密钥和各项限额');};
const conflict=()=>{throw new SettingsError(409,'设置已变更，请刷新核对后再操作');};
export function validateSettings(body) {
  if (!body || typeof body!=='object' || Array.isArray(body)) invalid();
  const {provider,workspace,model,keyAction,apiKey,dailyCents,monthlyCents}=body;
  const allowed=[...fields,...rules,'revision','keyAction',...(keyAction==='replace'?['apiKey']:[])];
  if (Object.keys(body).length!==allowed.length || !allowed.every(k=>Object.hasOwn(body,k)) ||
    !between(body.revision,0,2147483646) || !priceFor(provider,model) ||
    (workspace!=='' && !endpoints(provider,workspace)) ||
    !['keep','replace','clear'].includes(keyAction) ||
    (keyAction==='replace' && (!validKey(apiKey) || !endpoints(provider,workspace))) ||
    !between(dailyCents,0,100000) || !between(monthlyCents,0,100000) ||
    !between(body.tierMask,1,15) || !between(body.intervalDays,1,90) ||
    !between(body.replyHours,1,168) || !between(body.dailySendLimit,0,50) ||
    !['3:4','1:1','9:16'].includes(body.imageRatio)) invalid();
}

const auditView=(s,p)=>({...pick(s,fields),...pick(p,rules),revision:p.revision,modelEnabled:p.modelEnabled,keySaved:!!s.sealedKey});
const getRow=db=>db.aiSettings.findUniqueOrThrow({where:{id:1}});
export function aiRuntime({master=readMaster(process.env.M77_AI_MASTER_KEY_FILE),
  enabled=process.env.M77_AI_ENABLED==='true',transport=globalThis.fetch}={}) {
  const canUse=(s,key)=>Boolean(enabled && key && priceFor(s.provider,s.model) && endpoints(s.provider,s.workspace));
  function view(s,p) {
    const key=unlock(master,s);
    return {...auditView(s,p),enabled:p.enabled,masterReady:!!master,serverEnabled:enabled,
      keyMask:key?'•••• '+key.slice(-4):'',canTest:canUse(s,key),
      configured:canUse(s,key) && s.dailyCents>0 && s.monthlyCents>0,
      catalog:catalog.map(({provider,model})=>({provider,model}))};
  }
  return {
    async read(tx) { return view(await getRow(tx),await readPolicy(tx)); },
    async plan(tx) {
      if (!enabled || !master) return null;
      const s=await getRow(tx), key=unlock(master,s);
      if (!canUse(s,key) || !s.dailyCents || !s.monthlyCents) return null;
      return {model:s.model,reserve:reservation(priceFor(s.provider,s.model)),
        writer:createWriter({...pick(s,fields),key},transport)};
    },
    async save(db,req) {
      const body=req.body;
      validateSettings(body);
      if (body.keyAction==='replace' && process.env.NODE_ENV==='production' && req.protocol!=='https')
        throw new SettingsError(400,'录入密钥需要 HTTPS 安全连接');
      return db.$transaction(async tx=>{
        await lockPolicy(tx);
        const p=await readPolicy(tx);
        if (p.revision!==body.revision) conflict();
        const s=await getRow(tx);
        const moved=s.provider!==body.provider || s.workspace!==body.workspace;
        if (moved && s.sealedKey && body.keyAction==='keep')
          throw new SettingsError(409,'更换供应商或工作空间需同时更换或清除原密钥');
        const data=pick(body,fields);
        if (body.keyAction==='clear') data.sealedKey=null;
        if (body.keyAction==='replace') {
          if (!master || (s.sealedKey && !unlock(master,s)))
            throw new SettingsError(409,'主密钥不可用或原密钥无法解密，请先核对服务器配置');
          data.sealedKey=seal(master,data,body.apiKey);
        }
        const saved=await tx.aiSettings.update({where:{id:1},data});
        const disable=moved || body.keyAction!=='keep' || s.model!==saved.model || !view(saved,p).configured;
        const policy=await tx.outreachPolicy.update({where:{id:1},data:{
          ...pick(body,rules),revision:{increment:1},...(disable && {modelEnabled:false})}});
        await memberAudit(tx,req,'ai-settings','ai-settings','1',auditView(s,p),
          {...auditView(saved,policy),keyAction:body.keyAction});
        return view(saved,policy);
      });
    },
    async test(db,body) {
      if (!body || !between(body.revision,0,2147483646) || Object.keys(body).length!==1) invalid();
      const config=await db.$transaction(async tx=>{
        await lockPolicy(tx);
        if ((await readPolicy(tx)).revision!==body.revision) conflict();
        const s=await getRow(tx),key=unlock(master,s);
        if (!canUse(s,key)) throw new SettingsError(409,'请先核实服务器外调开关、主密钥及已保存的 API Key');
        return {...pick(s,fields),key};
      });
      const result=await testConnection(config,transport);
      if ((await readPolicy(db)).revision!==body.revision) conflict();
      return result;
    }
  };
}
