// Explicitly invoked only in a disposable local MySQL 8 environment.
// Run from backend/app. Refuse MariaDB, remote addresses and nonempty databases.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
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
assert.ok(!process.env.M77_TEMP_ADAPTER && !process.env.NODE_OPTIONS);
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
  exec(prisma,['migrate','deploy']);
  exec(prisma,['migrate','status']);
  assert.equal((await db.member.findUniqueOrThrow({where:{id:'m77probe'}})).name,'虚构迁移探针');
  assert.equal(await db.memberOutreach.count(),0);
  assert.equal((await db.outreachPolicy.findUniqueOrThrow({where:{id:1}})).enabled,false);
  env.M77_REAL_MYSQL8='1';
  exec(process.execPath,['--import','tsx','--test','--test-concurrency=1','tests/outreach/flow.test.js']);
  exec(process.execPath,['--import','tsx',join(app,'tests/outreach/legacy-probe.mjs')],old);
  assert.equal((await db.outreachPolicy.findUniqueOrThrow({where:{id:1}})).enabled,false);
  console.log('MySQL 8 migration, concurrent requests and v1.0.12 compatibility passed. Test DB retained.');
} finally {
  await db.$disconnect();
  rmSync(tmp,{recursive:true,force:true});
}
