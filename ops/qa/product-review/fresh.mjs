import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import {createMockServer} from './history/mock-server.mjs';
import {writeFileSync} from 'node:fs';
const server=createMockServer(19491);
await server.start();
const browser=await chromium.launch({channel:'chrome'});
try {
const ctx=await browser.newContext({viewport:{width:390,height:844}});
await ctx.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
const p=await ctx.newPage();
await p.goto(server.baseUrl+'/?mode=live&startapp=round_1'); await p.waitForTimeout(800);
const payload=await p.evaluate(async()=>{const report=await (await import('/js/data.js')).fetchRoundReport(1);return (await import('/js/share.js')).buildRoundReportSharePayload(report.view)});
const gp=await browser.newContext();
await gp.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
const guest=await gp.newPage();await guest.goto(payload.webLink);await guest.waitForTimeout(500);
const landing=await guest.evaluate(async()=>({mode:(await import('/js/config.js')).config.mode,text:document.querySelector('main')?.innerText.slice(0,350)}));
console.log(JSON.stringify({payload,landing},null,2));
const ticket={ticketAddress:'EQ_QA_RECEIPT',roundId:1,amountRaw:'321000000000',principalDone:true,immediateClaimed:true,immediateClaimedRaw:'42000000000',lockedClaimedRaw:'0',claimableTotalRaw:'0',lockedRemainingRaw:'0',roundState:'SUCCEEDED'};
await p.route('**/api/user/**',r=>r.fulfill({json:{ok:true,ts:Date.now(),data:{ticketsAvailable:true,claimableRaw:'0',lockedRaw:'0',tickets:[ticket]}}}));
await p.evaluate(async()=>{const {store}=await import('/js/store.js');store.update(s=>{s.settings.language='en-US';s.user.connected=true;s.user.address='EQ_QA_LOCAL_AGG'});const el=document.createElement('section');el.id='qa-vault';document.body.prepend(el);(await import('/js/quest/vault-view.js')).renderVaultView(el,()=>{});});
await p.waitForTimeout(1000);console.log('RECEIPT',await p.locator('#qa-vault [data-vault-bucket="received"]').innerText());
} finally {await browser.close();server.stop();}
