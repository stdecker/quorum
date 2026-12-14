const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { discoverScientificEnvironment, runScientificScript } = require('../src/scientific')

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-science-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

test('scientific runtime discovery reports package availability and useful missing-runtime guidance', async () => {
  const env = await discoverScientificEnvironment({ python: process.env.QUORUM_PYTHON || 'python', rscript: 'quorum-Rscript-not-installed' })
  assert.equal(typeof env.python.available, 'boolean')
  assert.equal(typeof env.R.available, 'boolean')
  if (!env.R.available) assert.match(env.R.guidance, /Install R/)
  if (env.python.available) assert.ok('numpy' in env.python.packages)
})

test('scientific script runs locally, hashes inputs, and records changed artifacts and logs', async t => {
  const root = workspace(t)
  fs.writeFileSync(path.join(root, 'values.csv'), 'value\n1\n3\n5\n')
  fs.writeFileSync(path.join(root, 'analysis.py'), `import csv,json,statistics\nwith open('values.csv',newline='') as f: values=[int(x['value']) for x in csv.DictReader(f)]\nwith open('results.json','w') as f: json.dump({'n':len(values),'mean':statistics.mean(values),'sample_sd':statistics.stdev(values)},f)\nprint('analysis complete')\n`)
  const result = await runScientificScript({ scriptPath: 'analysis.py', inputs: ['values.csv'], workspaceRoot: root, python: process.env.QUORUM_PYTHON || 'python' })
  assert.equal(result.verified, true)
  assert.equal(result.status, 'completed')
  assert.equal(result.inputs[0].sha256.length, 64)
  assert.ok(result.artifacts.some(a => a.path.endsWith('results.json')))
  assert.match(result.stdout, /analysis complete/)
  assert.ok(fs.existsSync(result.recordPath))
})

test('synthetic clinical analysis runs supported descriptive, paired, regression, power, checks, and figure with independent numeric checks', async t => {
  const root = workspace(t), python = process.env.QUORUM_PYTHON || 'python'
  const env = await discoverScientificEnvironment({ python, rscript: 'quorum-Rscript-not-installed' })
  const required = ['numpy', 'pandas', 'scipy', 'matplotlib']
  if (!env.python.available || required.some(name => !env.python.packages[name])) { t.skip(`Scientific Python packages unavailable: ${required.filter(name => !env.python.packages[name]).join(', ')}`); return }
  const rows = ['participant,age,baseline,followup']
  for (let i = 1; i <= 24; i++) { const base = 60 + i * 0.7 + (i % 3) * 1.3; const improvement = 3.2 + (i % 5) * 0.35; rows.push(`S${String(i).padStart(2, '0')},${25 + i},${base.toFixed(3)},${(base + improvement).toFixed(3)}`) }
  fs.writeFileSync(path.join(root, 'synthetic-wearable.csv'), rows.join('\n') + '\n')
  const script = `import json\nimport numpy as np, pandas as pd, scipy, matplotlib\nfrom scipy import stats\nimport matplotlib.pyplot as plt\ndf=pd.read_csv('synthetic-wearable.csv')\nassert df.participant.is_unique and len(df)==24 and df.notna().all().all()\npaired=stats.ttest_rel(df.followup,df.baseline)\nreg=stats.linregress(df.baseline,df.followup)\nresid=df.followup-(reg.intercept+reg.slope*df.baseline)\nshapiro=stats.shapiro(resid)\nlevene=stats.levene(df.baseline,df.followup)\ndelta=df.followup-df.baseline\neffect=float(delta.mean()/delta.std(ddof=1))\n# Exact two-sided noncentral-t power for a paired mean difference; increase n until >=80%.\npower_n=2\nwhile power_n<100000:\n dfree=power_n-1; crit=stats.t.ppf(.975,dfree); ncp=effect*np.sqrt(power_n); power=stats.nct.sf(crit,dfree,ncp)+stats.nct.cdf(-crit,dfree,ncp)\n if power>=.8: break\n power_n+=1\nmixed={'available':False,'status':'not installed or incompatible'}\ntry:\n from statsmodels.formula.api import mixedlm\n long=df.melt(id_vars=['participant'],value_vars=['baseline','followup'],var_name='time',value_name='value'); long['time_after']=(long.time=='followup').astype(int)\n fit=mixedlm('value ~ time_after',data=long,groups=long['participant']).fit(reml=False,method='lbfgs')\n mixed={'available':True,'status':'fit','timeEffect':float(fit.params['time_after']),'pValue':float(fit.pvalues['time_after'])}\nexcept Exception as e: mixed={'available':False,'status':'unavailable: '+type(e).__name__+': '+str(e)}\nfig,ax=plt.subplots(figsize=(7.2,4.5),layout='constrained')\nfor _,r in df.iterrows(): ax.plot([0,1],[r.baseline,r.followup],color='#8aa4b8',alpha=.28,linewidth=.8)\nax.plot([0,1],[df.baseline.mean(),df.followup.mean()],marker='o',color='#0072B2',linewidth=3,label='Synthetic group mean')\nax.set(xticks=[0,1],xticklabels=['Baseline','Follow-up'],ylabel='Synthetic signal score (a.u.)',title='Fictional wearable feasibility dataset (n=24)'); ax.legend(); fig.savefig('synthetic-figure.png',dpi=300); plt.close(fig)\nresult={'syntheticOnly':True,'n':len(df),'baselineMean':float(df.baseline.mean()),'baselineSampleSD':float(df.baseline.std(ddof=1)),'followupMean':float(df.followup.mean()),'followupSampleSD':float(df.followup.std(ddof=1)),'meanDifference':float(delta.mean()),'pairedT':float(paired.statistic),'pairedP':float(paired.pvalue),'regressionR2':float(reg.rvalue**2),'regressionSlope':float(reg.slope),'assumptions':{'shapiroRegressionResidualP':float(shapiro.pvalue),'leveneBaselineFollowupP':float(levene.pvalue)},'illustrativeSampleSizeForPairedEffectAt80pct':int(power_n),'achievedPower':float(power),'mixedEffectsModel':mixed,'packages':{'numpy':np.__version__,'pandas':pd.__version__,'scipy':scipy.__version__,'matplotlib':matplotlib.__version__}}\nwith open('analysis-results.json','w') as f: json.dump(result,f,indent=2)\nprint(json.dumps({'n':len(df),'meanDifference':result['meanDifference'],'pairedP':result['pairedP'],'regressionR2':result['regressionR2'],'mixedEffectsModel':mixed,'figure':'synthetic-figure.png'}))\n`
  fs.writeFileSync(path.join(root, 'analysis.py'), script)
  const run = await runScientificScript({ runtime: 'python', scriptPath: 'analysis.py', inputs: ['synthetic-wearable.csv'], workspaceRoot: root, python })
  const result = JSON.parse(fs.readFileSync(path.join(root, 'analysis-results.json'), 'utf8'))
  const data = fs.readFileSync(path.join(root, 'synthetic-wearable.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map(line => line.split(',').map((v, i) => i === 0 ? v : Number(v)))
  const mean = column => data.reduce((sum, row) => sum + row[column], 0) / data.length
  const independentBaselineMean = mean(2), independentFollowupMean = mean(3)
  assert.equal(result.syntheticOnly, true); assert.equal(result.n, data.length)
  assert.ok(Math.abs(result.baselineMean - independentBaselineMean) < 1e-10)
  assert.ok(Math.abs(result.followupMean - independentFollowupMean) < 1e-10)
  assert.ok(Math.abs(result.meanDifference - (independentFollowupMean - independentBaselineMean)) < 1e-10)
  assert.ok(Number.isFinite(result.pairedT) && result.pairedP >= 0 && result.pairedP <= 1)
  assert.ok(Number.isFinite(result.regressionR2) && Number.isFinite(result.regressionSlope))
  assert.ok(result.assumptions.shapiroRegressionResidualP >= 0 && result.assumptions.shapiroRegressionResidualP <= 1)
  assert.ok(result.assumptions.leveneBaselineFollowupP >= 0 && result.assumptions.leveneBaselineFollowupP <= 1)
  assert.ok(result.illustrativeSampleSizeForPairedEffectAt80pct > 0 && result.achievedPower >= 0.8)
  if (env.python.packageErrors.statsmodels) { assert.match(env.python.packageErrors.statsmodels, /_lazywhere/); assert.equal(result.mixedEffectsModel.available, false); assert.match(result.mixedEffectsModel.status, /_lazywhere/) }
  else { assert.equal(result.mixedEffectsModel.available, true); assert.ok(Number.isFinite(result.mixedEffectsModel.timeEffect)); assert.ok(result.mixedEffectsModel.pValue >= 0 && result.mixedEffectsModel.pValue <= 1) }
  const figure = fs.readFileSync(path.join(root, 'synthetic-figure.png'))
  assert.equal(figure.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(figure.readUInt32BE(16) >= 1000 && figure.readUInt32BE(20) >= 500)
  assert.ok(run.artifacts.some(a => a.path.endsWith('analysis-results.json')))
  assert.ok(run.artifacts.some(a => a.path.endsWith('synthetic-figure.png')))
  assert.equal(run.inputs[0].path, 'synthetic-wearable.csv')
})

test('scientific runner blocks path escapes and records timeout failures', async t => {
  const root = workspace(t), outside = path.join(path.dirname(root), `outside-${path.basename(root)}.py`)
  fs.writeFileSync(outside, 'print(1)')
  t.after(() => fs.rmSync(outside, { force: true }))
  await assert.rejects(runScientificScript({ scriptPath: outside, workspaceRoot: root }), /inside the authorized/)
  fs.writeFileSync(path.join(root, 'slow.py'), 'import time\ntime.sleep(10)\n')
  await assert.rejects(runScientificScript({ scriptPath: 'slow.py', workspaceRoot: root, timeoutMs: 1000, python: process.env.QUORUM_PYTHON || 'python' }), /timed out/)
  const records = fs.readdirSync(path.join(root, '.quorum', 'analysis')).map(name => JSON.parse(fs.readFileSync(path.join(root, '.quorum', 'analysis', name), 'utf8')))
  assert.ok(records.some(record => record.status === 'timed-out'))
})
