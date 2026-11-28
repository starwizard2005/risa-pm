"""CampusFest 2027 (Bengaluru) attendee growth model.
Calibrated on CampusFest 2025 records (sourced); 2027 levers are labelled assumptions."""
import json, math
# ---- 2025 calibration (computed from the dataset, external people only, deduped) ----
C25 = {  # leads=identified external, reg=registered, conf=confirmed at event eve, open=interested+waitlisted, att=unique verified visitors, spend INR
 'ambassadors': dict(leads=600, reg=520, conf=480, open=17, att=390, spend=42000),
 'paid_social': dict(leads=960, reg=680, conf=580, open=40, att=340, spend=93000),
 'creators':    dict(leads=490, reg=350, conf=290, open=24, att=175, spend=59000),
 'college':     dict(leads=500, reg=450, conf=420, open=12, att=385, spend=31000),
 'referrals':   dict(leads=410, reg=350, conf=320, open=12, att=275, spend=19000),
 'organic':     dict(leads=290, reg=250, conf=225, open=8,  att=195, spend=14000),
 'community':   dict(leads=250, reg=200, conf=185, open=4,  att=165, spend=16000),
}
WALKINS25 = 125
DAY1_SHARE = 1430/2050          # share of unique visitors present on Day 1 (2025)
for k,v in C25.items():
    v['r']=v['reg']/v['leads']; v['c']=v['conf']/v['reg']; v['u']=v['open']/v['reg']; v['s']=v['att']/v['conf']

def run(sc):
    """sc: scenario dict. returns per-channel table + totals"""
    out={}; budget=sc['fixed_costs']
    def chan(name, leads, base, d_r=0, d_s=0, spend=0):
        b=C25[base]; r=min(.97,b['r']+d_r); c=b['c']; u=b['u']; s=min(.97,b['s']+d_s)
        reg=leads*r
        conf=reg*(c+u*sc['open_recovery'])
        s_eff=1-(1-s)*(1-sc['noshow_reduction'])          # show-up engine: relative no-show cut
        att=conf*s_eff
        out[name]=dict(leads=leads,reg=reg,conf=conf,show=s_eff,att=att,spend=spend)
    # paid reach channels: concave response to spend, elasticity beta
    beta=sc['beta']
    chan('College Club Alliance', sc['colleges']*sc['leads_per_college'], 'college', d_r=sc['college_dr'], d_s=sc['college_ds'], spend=sc['colleges']*sc['leads_per_college']*sc['college_cpl']+sc['college_fixed'])
    chan('Ambassadors (pay-per-visitor)', sc['amb_leads'], 'ambassadors', d_s=sc['amb_ds'], spend=sc['amb_spend'])
    chan('Paid social (retarget/lookalike)', C25['paid_social']['leads']*(sc['paid_spend']/93000)**beta, 'paid_social', d_s=sc['paid_ds'], spend=sc['paid_spend'])
    chan('Creators (performance-only)', C25['creators']['leads']*(sc['creator_spend']/59000)**beta, 'creators', spend=sc['creator_spend'])
    chan('Organic search', 290*sc['organic_mult'], 'organic', spend=14000)
    chan('Community groups', 250*sc['community_mult'], 'community', spend=16000)
    nonref_reg=sum(v['reg'] for v in out.values())
    # squad referral loop: k referral leads per registrant, 2 generations
    k=sc['k']; rr=C25['referrals']['r']
    ref_leads=nonref_reg*k*(1+k*rr)
    chan('Squad referrals', ref_leads, 'referrals', spend=ref_leads*sc['ref_cpl'])
    pre=sum(v['att'] for v in out.values())
    walk=WALKINS25*sc['walkin_mult']
    plus1=pre*DAY1_SHARE*sc['plus1_rate']           # Day-1 visitors who bring a NEW friend on Day 2
    out['Walk-ins (gate QR capture)']=dict(leads=walk,reg=0,conf=0,show=1,att=walk,spend=0)
    out['Day-2 +1 guest pass']=dict(leads=plus1,reg=0,conf=0,show=1,att=plus1,spend=plus1*sc['plus1_cost'])
    T={k2:sum(v[k2] for v in out.values()) for k2 in ['leads','reg','conf','att','spend']}
    T['spend']+=budget
    T['unique_cap']=sc['day_cap']/DAY1_SHARE
    T['att_capped']=min(T['att'],T['unique_cap'])
    T['cac']=T['spend']/T['att_capped']
    T['day1_load']=(T['att']-plus1)*DAY1_SHARE
    return out,T

REPLAY=dict(fixed_costs=0,open_recovery=0,noshow_reduction=0,beta=1,colleges=20,leads_per_college=25,college_dr=0,college_ds=0,college_cpl=62,college_fixed=0,
            amb_leads=600,amb_ds=0,amb_spend=42000,paid_spend=93000,paid_ds=0,creator_spend=59000,organic_mult=1,community_mult=1,
            k=None,ref_cpl=46.34,walkin_mult=1,plus1_rate=0,plus1_cost=0,day_cap=3500)
BASE=dict(fixed_costs=25000+25000,   # show-up engine 25k + held reserve 25k (counted as spent)
          open_recovery=0.40, noshow_reduction=0.20, beta=0.6,
          colleges=45, leads_per_college=21, college_dr=-0.03, college_ds=-0.03, college_cpl=62, college_fixed=20000,
          amb_leads=600, amb_ds=0.03, amb_spend=42000, paid_spend=40000, paid_ds=0.03, creator_spend=10000,
          organic_mult=1.0, community_mult=1.0, k=0.20, ref_cpl=46, walkin_mult=1.2, plus1_rate=0.06, plus1_cost=40, day_cap=3500)
STRETCH=dict(BASE, open_recovery=0.60, noshow_reduction=0.30, colleges=70, leads_per_college=22, college_dr=-0.04, college_ds=-0.04, college_fixed=25000,
          amb_leads=700, amb_ds=0.05, k=0.30, walkin_mult=1.5, plus1_rate=0.12, paid_spend=30000, fixed_costs=25000, community_mult=1.2)

if __name__=='__main__':
    # replay check: k such that referral leads = 410 with 2025 non-referral registrations
    o,_=run(dict(REPLAY,k=0.0)); nonref=sum(v['reg'] for v in o.values())-0
    # solve k*(1+k*rr)*nonref=410
    rr=C25['referrals']['r']; k=(-1+math.sqrt(1+4*rr*410/nonref))/(2*rr)
    o,T=run(dict(REPLAY,k=k)); print('REPLAY k=%.4f'%k, {a:round(b) for a,b in T.items()})
    res={}
    for name,sc in [('base',BASE),('stretch',STRETCH)]:
        o,T=run(sc); res[name]=dict(channels=o,totals=T)
        print('\n=== ',name)
        for c,v in o.items(): print(f"{c:36s} leads {v['leads']:7.0f} reg {v['reg']:6.0f} conf {v['conf']:6.0f} show {v['show']:.3f} att {v['att']:6.0f} spend {v['spend']:8.0f}")
        print({a:round(b,1) for a,b in T.items()})
