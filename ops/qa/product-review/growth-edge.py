import runpy
from pathlib import Path
calc=runpy.run_path(str(Path(__file__).with_name('growth-pilot-drill.py')))['compute_pilot_report']
ev=dict(userKey='viewer',identityType='tg_consented',eventType='slot_inspect',visibility='visible',roundId=1,referrerKey=None,source='bot_status')
first=dict(ev,utcDay='2026-11-21',rewarded=False)
back=dict(ev,utcDay='2026-11-28',rewarded=True)
sample=dict(_meta={'reportDateUtc':'2026-11-29'},pilotCostSample={'organicBaseline':{'matureCohort':2,'d7Retained':1},'pilotRewarded':{'matureCohort':2,'d7Retained':1,'a9SpentRaw':'0','gramSpentNano':'0','cashSpentUsdCents':0}})
for events in ([first,back],[back,first]):
 print('D7',calc(dict(sample,events=events))['funnelAndRetention']['d7ByGroup'])
e=dict(first,referrerKey='unknown-sender',source='squad_entry')
print('Attribution',calc(dict(sample,events=[dict(first,userKey='someone-else',eventType='share_panel_open'),e]))['funnelAndRetention'])
