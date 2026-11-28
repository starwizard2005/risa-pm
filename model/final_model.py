"""Base/stretch scenarios, Monte Carlo (20k draws), tornado sensitivities and lever contributions.
Run: python3 model/final_model.py"""
import importlib.util, json, random, statistics as st, math
import os
spec=importlib.util.spec_from_file_location('m', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'model.py')); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
BASE=dict(m.BASE, colleges=55, leads_per_college=22, amb_leads=650, k=0.22, paid_spend=35000, creator_spend=8000, fixed_costs=50000, college_fixed=20000)
STRETCH=dict(BASE, colleges=75, leads_per_college=24, college_dr=-0.04, college_ds=-0.04, college_cpl=55, college_fixed=25000, amb_leads=750, amb_ds=0.05,
       k=0.32, ref_cpl=30, open_recovery=0.6, noshow_reduction=0.30, walkin_mult=1.5, plus1_rate=0.12, paid_spend=20000, creator_spend=1e-9,
       fixed_costs=25000, community_mult=1.2, organic_mult=1.15)
RANGES={'colleges':(35,55,75),'leads_per_college':(15,22,28),'college_dr':(-0.08,-0.03,0),'college_ds':(-0.08,-0.03,0),'amb_leads':(500,650,800),
 'amb_ds':(0,0.03,0.06),'beta':(0.4,0.6,0.9),'paid_ds':(0,0.03,0.06),'k':(0.12,0.22,0.35),'open_recovery':(0.2,0.4,0.7),'noshow_reduction':(0.05,0.2,0.35),
 'walkin_mult':(0.8,1.2,1.6),'plus1_rate':(0.02,0.06,0.14),'organic_mult':(0.8,1,1.2),'community_mult':(0.8,1,1.2)}
def tri(a,c,b): return random.triangular(a,b,c)
if __name__=='__main__':
    out={}
    for n,sc in [('base',BASE),('stretch',STRETCH)]:
        o,T=m.run(sc); out[n]={'channels':o,'totals':T}
        print(n,{a:round(b) for a,b in T.items()})
    random.seed(7); sims=[]
    for i in range(20000):
        sc=dict(BASE); 
        for k,(a,c,b) in RANGES.items(): sc[k]=tri(a,c,b)
        sc['colleges']=round(sc['colleges'])
        o,T=m.run(sc); sims.append((T['att_capped'],T['spend']))
    att=sorted(s[0] for s in sims); q=lambda p: att[int(p*len(att))]
    mc={'p10':q(.10),'p50':q(.5),'p90':q(.9),'mean':st.mean(att),'p_beat_2025':sum(a>2050 for a in att)/len(att),'p_beat_2200':sum(a>2200 for a in att)/len(att),
        'p_ge_3870':sum(a>=out['stretch']['totals']['att'] for a in att)/len(att),'spend_p50':sorted(s[1] for s in sims)[10000],'spend_p90':sorted(s[1] for s in sims)[18000]}
    print({k:round(v,3) for k,v in mc.items()})
    # tornado: swing each param low->high holding others at base
    torn=[]
    for k,(a,c,b) in RANGES.items():
        lo=m.run(dict(BASE,**{k:a}))[1]['att']; hi=m.run(dict(BASE,**{k:b}))[1]['att']; torn.append((k,lo,hi,abs(hi-lo)))
    torn.sort(key=lambda x:-x[3])
    for t in torn: print('%-18s %6.0f %6.0f swing %5.0f'%t)
    out['mc']=mc; out['tornado']=torn; out['base_params']=BASE; out['stretch_params']=STRETCH; out['ranges']=RANGES
    # lever contribution (base): remove each lever
    def without(**kw): return m.run(dict(BASE,**kw))[1]['att']
    b=out['base']['totals']['att']
    contrib={'Show-Up Engine':b-without(noshow_reduction=0,open_recovery=0),
      'College Club Alliance (vs 2025 scale)':b-without(colleges=20,leads_per_college=25,college_dr=0,college_ds=0),
      'Squad referral loop + Day-2 +1':b-without(k=0.1485,plus1_rate=0),
      'Ambassador pay-per-visitor':b-without(amb_leads=600,amb_ds=0),
      'Paid reach cut (₹152k→₹43k)':b-without(paid_spend=93000,creator_spend=59000,paid_ds=0)}
    print({k:round(v) for k,v in contrib.items()}); out['contrib_base']=contrib
    json.dump(out,open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'model_output.json'),'w'),indent=1,default=float)
