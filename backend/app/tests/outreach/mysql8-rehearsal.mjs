// Explicitly invoked only in a disposable local MySQL 8 environment.
// Run from backend/app. Refuse MariaDB, remote addresses and nonempty databases.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const url=new URL(process.env.DATABASE_URL);
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.M77_AI_ENABLED,'false');
assert.equal(url.protocol,'mysql:');
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.port,'13439');
assert.equal(url.pathname,'/m77_ai_test');
assert.equal(url.search+url.hash,'');
assert.ok(!process.env.M77_TEMP_ADAPTER && !process.env.NODE_OPTIONS && !process.env.M77_AI_KEY);
assert.ok(process.env.M77_MYSQL_BIN && process.env.M77_TEST_CNF,'Provide local MySQL utilities and a private test client config');
const app=process.cwd(), root=resolve(app,'../..');
const prisma=join(app,'node_modules/.bin/prisma');
const env={...process.env,DB_CONNECTION_LIMIT:'6',SMS_PROVIDER:'mock',WECHAT_MOCK_ENABLED:'false',CHECKPOINT_DISABLE:'1'};
const exec=(cmd,args,cwd=app)=>execFileSync(cmd,args,{cwd,env,stdio:'inherit'});
const {default:db}=await import('../../src/db/prisma.js');
const tmp=mkdtempSync(join(tmpdir(),'m77-mysql8-'));
try {
  const [info]=await db.$queryRaw`SELECT VERSION() AS version, DATABASE() AS dbName,
    (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()) AS tablesCount`;
  assert.match(info.version,/^8[.]/);
  assert.doesNotMatch(info.version,/mariadb/i);
  assert.equal(info.dbName,'m77_ai_test');
  assert.equal(Number(info.tablesCount),0,'Use an empty disposable test database');
  console.log('Verified MySQL',info.version);
  const archive=join(tmp,'old.tar'),old=join(tmp,'backend/app');
  exec('git',['archive','-o',archive,'6fadf296c89e5f75663d19a6b8911ee3635e1954','backend/app/src','backend/app/package.json','backend/app/prisma','backend/app/prisma.config.js'],root);
  exec('tar',['-xf',archive,'-C',tmp]);
  symlinkSync(join(app,'node_modules'),join(old,'node_modules'),'dir');
  exec(prisma,['generate'],old);
  exec(prisma,['migrate','deploy'],old);
  await db.member.create({data:{id:'m77probe',name:'虚构迁移探针',phone:'00000000000'}});
  await recoveryProbe(old);
  // Rehearse the exact previous production schema, including a previously enabled store.
  const v13=join(tmp,'release13'), archive13=join(tmp,'release13.tar');
  exec('git',['archive','-o',archive13,'2e673d8c912d8f482d4bf49b4a33d42225ac5a58','backend/app/prisma','backend/app/prisma.config.js','backend/app/package.json'],root);
  exec('mkdir',['-p',v13]);
  exec('tar',['-xf',archive13,'-C',v13]);
  const release=join(v13,'backend/app');
  symlinkSync(join(app,'node_modules'),join(release,'node_modules'),'dir');
  exec(prisma,['migrate','deploy'],release);
  await db.$executeRawUnsafe('UPDATE OutreachPolicy SET enabled=1,modelEnabled=1,revision=17 WHERE id=1');
  exec(prisma,['migrate','deploy']);
  const policy=await db.outreachPolicy.findUniqueOrThrow({where:{id:1}});
  assert.equal(policy.revision,18);
  assert.ok(!policy.enabled && !policy.modelEnabled);
  assert.equal((await db.aiSettings.findUniqueOrThrow({where:{id:1}})).sealedKey,null);
  exec(prisma,['migrate','status']);
  exec(prisma,['migrate','diff','--from-config-datasource','--to-schema','prisma/schema.prisma','--exit-code']);
  assert.equal((await db.member.findUniqueOrThrow({where:{id:'m77probe'}})).name,'虚构迁移探针');
  assert.equal(await db.memberOutreach.count(),0);
  assert.equal((await db.outreachPolicy.findUniqueOrThrow({where:{id:1}})).enabled,false);
  env.M77_REAL_MYSQL8='1';
  env.M77_OLD_APP=old;
  exec(process.execPath,['--import','tsx','--test','--test-concurrency=1','tests/outreach/flow.test.js']);
  exec(process.execPath,['--import','tsx',join(app,'tests/outreach/legacy-probe.mjs')],old);
  assert.equal((await db.outreachPolicy.findUniqueOrThrow({where:{id:1}})).enabled,false);
  exec(prisma,['migrate','deploy']);
  console.log('MySQL 8 migration, concurrent requests and v1.0.12 compatibility passed. Test DB retained.');
} finally {
  await db.$disconnect();
  rmSync(tmp,{recursive:true,force:true});
}

async function recoveryProbe(old) {
  // Test only on a fresh random sibling DB on this verified local server.
  const bin=env.M77_MYSQL_BIN, config=env.M77_TEST_CNF;
  assert.ok(bin && config);
  const flags=['--defaults-file='+config,'--protocol=TCP','--host=127.0.0.1','--port=13439'];
  const mysql=(sql,input)=>execFileSync(join(bin,'mysql'),[...flags,'--batch','--skip-column-names',...sql],
    {input,encoding:'utf8'}).trim();
  const query=sql=>mysql(['--execute',sql]);
  const [instance]=await db.$queryRaw`SELECT @@server_uuid AS serverId`;
  assert.equal(query('SELECT @@server_uuid'),instance.serverId);
  const backup=name=>execFileSync(join(bin,'mysqldump'),[...flags,'--single-transaction','--no-tablespaces',
    '--set-gtid-purged=OFF','--skip-comments','--skip-dump-date','--order-by-primary',name],{maxBuffer:8*1024*1024});
  const dump=backup('m77_ai_test');
  const scratch='m77_ai_recovery_test_'+randomBytes(8).toString('hex');
  const create=()=>query('CREATE DATABASE '+scratch+' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
  const drop=()=>query('DROP DATABASE '+scratch);
  const restore=()=>mysql([scratch],dump);
  const dest=new URL(url);dest.pathname='/'+scratch;
  const recoveryEnv={...env,DATABASE_URL:dest.href};
  const migrations='prisma/migrations',first='20261229190000_ai_outreach';
  const filename=join(old,migrations,first,'migration.sql');
  cpSync(join(app,migrations,first),join(old,migrations,first),{recursive:true});
  const sql=readFileSync(filename,'utf8');
  writeFileSync(filename,sql.replace(';',";\nSIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='QA intentional partial DDL';"));
  create();
  let owned=true;
  try {
    restore();
    assert.throws(()=>execFileSync(prisma,['migrate','deploy'],{cwd:old,env:recoveryEnv,stdio:'pipe'}),e=>
      (String(e.stdout)+String(e.stderr)).includes('QA intentional partial DDL'));
    assert.equal(query("SELECT COUNT(*) FROM "+scratch+"._prisma_migrations WHERE finished_at IS NULL"),'1');
    assert.equal(query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='"+scratch+
      "' AND table_name IN ('MemberOutreach','AiCall')"),'1');
    drop();owned=false;create();owned=true;
    restore();
    // MySQL emits redundant CHARACTER SET on re-created columns with explicit collation.
    const normalized=buffer=>buffer.toString().split('\n').map(line=>line.startsWith('  `')
      ? line.replace(' CHARACTER SET utf8mb4 COLLATE utf8mb4_',' COLLATE utf8mb4_'):line).join('\n');
    assert.ok(normalized(backup(scratch))===normalized(dump),'restored schema + synthetic rows differ');
    assert.equal(query("SELECT COUNT(*) FROM "+scratch+".Member WHERE id='m77probe'"),'1');
    execFileSync(prisma,['migrate','deploy'],{cwd:app,env:recoveryEnv,stdio:'inherit'});
    assert.equal(query('SELECT COUNT(*) FROM '+scratch+'._prisma_migrations WHERE finished_at IS NULL'),'0');
    assert.equal(query('SELECT enabled+modelEnabled FROM '+scratch+'.OutreachPolicy WHERE id=1'),'0');
    const guards=()=>query("SELECT GROUP_CONCAT(trigger_name ORDER BY trigger_name) FROM information_schema.triggers WHERE trigger_schema='"+scratch+"'");
    const triggers=guards();
    assert.equal(triggers,'outreach_identity_changed,outreach_purge_preference,outreach_service_renamed,outreach_unlink_calls');
    const upgraded=backup(scratch);
    drop();owned=false;create();owned=true;
    mysql([scratch],upgraded);
    assert.equal(guards(),triggers);
    // Prove the restored guards run. A name check alone would miss broken definers.
    const run=sql=>mysql([scratch,'--execute',sql]);
    run("INSERT INTO MemberOutreach(memberId,consent,evidenceRef,grantId,updatedBy,updatedAt) VALUES('m77probe','OPTED_IN','demo',1,'qa',NOW())");
    run("INSERT INTO AiCall(id,requestKey,paramsDigest,contextDigest,actorId,memberId,kind,scene,promptVersion,updatedAt) VALUES('qa','qa','a','b','qa','m77probe','COPY','qa','qa',NOW())");
    run("UPDATE Member SET status='DELETED' WHERE id='m77probe'");
    run("UPDATE Member SET status='ACTIVE' WHERE id='m77probe'");
    assert.equal(run("SELECT COUNT(*) FROM MemberOutreach WHERE consent='UNKNOWN' AND grantId IS NULL AND evidenceRef IS NULL AND reverifyAfter IS NOT NULL"),'1');
    run("UPDATE Member SET status='DELETED',phone=NULL,name='已删除会员-m77probe' WHERE id='m77probe'");
    assert.equal(run('SELECT COUNT(*) FROM MemberOutreach'),'0');
    assert.equal(run('SELECT COUNT(*) FROM AiCall WHERE memberId IS NULL'),'1');
    run("INSERT INTO Service(id,name,standardPrice,outreachApprovedName) VALUES('qa','虚构项目',1,'虚构项目')");
    run("UPDATE Service SET name='改名' WHERE id='qa'");
    assert.equal(run("SELECT COUNT(*) FROM Service WHERE id='qa' AND outreachApprovedName IS NULL"),'1');
    assert.equal(query("SELECT COUNT(*) FROM "+scratch+".Member WHERE id='m77probe'"),'1');
    console.log('Partial DDL, unfinished Prisma record, normalized restore, retry and post-upgrade trigger restore OK');
  } finally {
    if(owned)drop();
    rmSync(join(old,migrations,first),{recursive:true,force:true});
  }
}
