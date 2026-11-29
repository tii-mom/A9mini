import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import {createMockServer} from './history/mock-server.mjs';
import {writeFileSync} from 'node:fs';
const server=createMockServer(19491);
await server.start();
const browser=await chromium.launch({channel:'chrome'});
try {
for(const width of [320,360,390]) for(const language of ['en-US','zh-CN']) for(const theme of ['dark','light']){
const ctx=await browser.newContext({viewport:{width,height:844}});
await ctx.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
await ctx.addInitScript(({language,theme})=>localStorage.setItem('a9_ui_prefs_v1',JSON.stringify({settings:{language,themeMode:theme}})),{language,theme});
const p=await ctx.newPage();await p.goto(server.baseUrl+'/?mode=live&startapp=round_2');await p.locator('#q-view-current-round').waitFor();
console.log(width,language,theme,await p.evaluate(()=>['#btn-wallet-pill','#q-view-current-round','.q-price-cell small','.q-race-quote-target small'].map(sel=>{const e=document.querySelector(sel);const r=document.createRange();r.selectNodeContents(e);const t=r.getBoundingClientRect(),b=e.getBoundingClientRect();return [e.textContent.trim(),Math.round(Math.max(0,t.right-b.right,b.left-t.left))]})));
await p.screenshot({path:new URL('./layout-'+width+'-'+language+'-'+theme+'.png',import.meta.url).pathname});
await ctx.close();}
} finally {await browser.close();server.stop();}
