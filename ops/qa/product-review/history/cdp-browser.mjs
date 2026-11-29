import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import path from 'node:path';
export async function launchBrowser(dir){
 const browser=await chromium.launch({channel:'chrome'});
 return {version:browser.version(),close:()=>browser.close(),async newIsolatedPage({width=390,height=844,initScript=''}={}){
 const ctx=await browser.newContext({viewport:{width,height},isMobile:true,deviceScaleFactor:2});
 const blockedExternalUrls=[],pageErrors=[];
 await ctx.route('**/*',r=>{if(new URL(r.request().url()).hostname==='127.0.0.1')return r.continue();blockedExternalUrls.push(r.request().url());return r.abort()});
    const safeHook = `
      window.__QA_HOOKS__ = {
        openedUrls: [],
        clipboardWrites: [],
        nativeShares: [],
        tgShares: []
      };
      window.open = function(url) {
        window.__QA_HOOKS__.openedUrls.push(String(url || ''));
        return null;
      };
      try {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text) => {
              window.__QA_HOOKS__.clipboardWrites.push(String(text || ''));
              return undefined;
            },
            readText: async () => window.__QA_HOOKS__.clipboardWrites.at(-1) || ''
          }
        });
      } catch (_) {}
      try {
        navigator.share = async (data) => {
          window.__QA_HOOKS__.nativeShares.push(data);
          return undefined;
        };
      } catch (_) {}
      ${initScript}
    `;

 await ctx.addInitScript({content:safeHook});
 const p=await ctx.newPage();p.on('pageerror',e=>pageErrors.push(e.message));
 return {blockedExternalUrls,pageErrors,goto:async(u,t)=>{await p.goto(u);await p.waitForTimeout(t||900)}, reload:async(t)=>{await p.reload();await p.waitForTimeout(t||900)},evaluate:s=>p.evaluate('(async()=>{'+s+'})()'),screenshot:f=>p.screenshot({path:path.join(dir,f)}),close:()=>ctx.close()};
 }};
}
