import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankMemberInactivity, inactivityTier } from '../../src/services/memberInactivity.js';
const now = new Date('2026-12-25T16:30:00Z');
const at = days => new Date(now.getTime() - days * 86400000);
const member = (id, days = 0, extra = {}) => ({ id, name: '同名虚构顾客', status: 'ACTIVE', phone: '00000000001', registrationDate: at(days), packageHoldings: [], transactions: [], ...extra });
const card = (status = 'ACTIVE', remainingUses = 3, extra = {}) => ({ status, remainingUses, expiresAt: null, planName: '虚构次卡', usages: [], ...extra });
const tx = (days, transactionType = 'NORMAL') => ({ transactionTime: at(days), transactionType, items: [{ service: { name: '虚构消费项目' } }], staff: { name: '虚构美容师' } });
const usage = (days, extra = {}) => ({ usedAt: at(days), staffName: '虚构扣次美容师', reversedAt: null, ...extra });
test('all non-deleted members including zero balance and inactive, same names stay separate', () => {
 const r=rankMemberInactivity([member('a'),member('b',1,{status:'INACTIVE'}),member('c',2,{status:'DELETED'})],{now});
 assert.equal(r.total,2);assert.deepEqual(r.items.map(x=>x.memberId),['b','a']);assert.ok(r.items.every(x=>x.name==='同名虚构顾客'));assert.equal(r.counts.normal,2);
});
test('calendar day and all tier boundaries are exact',()=>{
 for(const [days,tier] of [[0,'normal'],[7,'normal'],[8,'attention'],[30,'attention'],[31,'followup'],[60,'followup'],[61,'risk']])assert.equal(inactivityTier(days),tier);
 const r=rankMemberInactivity([member('a',0,{registrationDate:new Date('2026-12-25T15:59:00Z')})],{now});assert.equal(r.items[0].daysAbsent,1);
});
test('most recent valid consumption or deduction wins independently of remaining card status',()=>{
 const row=member('a',90,{transactions:[tx(8)],packageHoldings:[card('VOID',0,{usages:[usage(4)],serviceNameSnapshot:'售出项目快照'})]});
 const r=rankMemberInactivity([row],{now}).items[0]; assert.equal(r.daysAbsent,4);assert.equal(r.lastServiceName,'售出项目快照');assert.equal(r.lastStaffName,'虚构扣次美容师');assert.equal(r.hasRemaining,false);
 row.transactions.push(tx(2));assert.equal(rankMemberInactivity([row],{now}).items[0].daysAbsent,2);
});
test('recharge, settlement collections, reversed and future usages do not reset visit',()=>{
 const row=member('a',61,{transactions:[tx(1,'CARD_PURCHASE'),tx(2,'PENDING_CLEAR')],packageHoldings:[card('ACTIVE',2,{usages:[usage(1,{reversedAt:at(0)}),usage(-1)]})]});
 const r=rankMemberInactivity([row],{now}).items[0];assert.equal(r.daysAbsent,61);assert.equal(r.neverVisited,true);assert.equal(r.tier,'risk');assert.equal(r.hasRemaining,true);
});
test('never-visited uses registration even with a recently purchased card; missing date explicit',()=>{
 const r=rankMemberInactivity([member('a',90,{packageHoldings:[card('ACTIVE',2,{purchasedAt:at(1)})]}),member('b',0,{registrationDate:null})],{now});
 assert.equal(r.items[0].daysAbsent,90);assert.equal(r.items[1].daysAbsent,null);assert.equal(r.items[1].tier,'unknown');assert.equal(r.counts.unknown,1);
});
test('active unexpired balance only, paused separately, empty/expired/closed ignored',()=>{
 const row=member('a',7,{packageHoldings:[card(),card('ACTIVE',4),card('PAUSED',5),card('ACTIVE',10,{expiresAt:now}),card('REFUNDED',10),card('VOID',10),card('ACTIVE',0),card('PAUSED',9,{expiresAt:at(1)})]});
 const r=rankMemberInactivity([row],{now}).items[0];assert.equal(r.remainingUses,7);assert.equal(r.cardCount,2);assert.equal(r.pausedUses,5);assert.equal(r.pausedCardCount,1);
 const p=rankMemberInactivity([member('p',0,{packageHoldings:[card('PAUSED',5)]})],{now,balance:'without'});assert.equal(p.total,1);assert.equal(p.items[0].hasRemaining,false);
});
test('combined search/balance/tier, counts before tier, pagination and phone privacy',()=>{
 const rows=[member('a',7),member('b',8,{packageHoldings:[card()]}),member('c',31,{packageHoldings:[card()]}),member('d',61,{status:'DELETED'})];
 const r=rankMemberInactivity(rows,{now,search:'00000000001',balance:'with',tier:'followup',pageSize:1});assert.equal(r.total,1);assert.equal(r.items[0].memberId,'c');assert.equal(r.counts.attention,1);assert.equal(r.counts.followup,1);assert.equal(r.counts.risk,0);assert.equal(r.items[0].phoneLast4,'0001');assert.equal(JSON.stringify(r).includes('00000000001'),false);
 const paged=rankMemberInactivity(rows,{now,page:2,pageSize:1});assert.equal(paged.total,3);assert.equal(paged.items[0].memberId,'b');
});
