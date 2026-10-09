import json,os,pathlib,stat
root=pathlib.Path('/measure');seen=set();groups={}
def add(group,st):
 d=groups.setdefault(group,{'logicalBytes':0,'allocatedBytes':0,'entries':0})
 d['logicalBytes']+=st.st_size;d['allocatedBytes']+=st.st_blocks*512;d['entries']+=1
for folder,dirs,files in os.walk(root,followlinks=False):
 for name in dirs+files:
  p=pathlib.Path(folder)/name;s=p.lstat();key=(s.st_dev,s.st_ino)
  if key in seen:continue
  seen.add(key);parts=p.relative_to(root).parts
  if parts[0]=='release':
   group='release-source'
   if 'node_modules' in parts:group='release-node_modules'
   elif any(x in parts for x in ('dist','dist-server','dist-selector')):group='release-build'
   elif '.codex-local' in parts:group='release-local-generated'
  else:group=parts[0]
  add(group,s)
static=[]
for p in (root/'release/frontend/apps').glob('*/dist*'):
 if p.is_dir() and p.name in ('dist','dist-selector'):
  total=sum(x.lstat().st_blocks*512 for x in p.rglob('*'));static.append({'path':str(p.relative_to(root/'release')),'allocatedBytes':total})
print(json.dumps({'groups':groups,'totalLogicalBytes':sum(x['logicalBytes'] for x in groups.values()),'totalAllocatedBytes':sum(x['allocatedBytes'] for x in groups.values()),'staticStageEstimatedAllocatedBytes':sum(x['allocatedBytes'] for x in static),'staticDirectories':static}))
