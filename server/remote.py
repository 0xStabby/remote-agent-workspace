# Runs over authenticated SSH; request data arrives on stdin, never in a shell expression.
import os,sys,json,hashlib,base64,subprocess,tempfile,stat
q=json.load(sys.stdin)
root=os.path.realpath(q['root'])
def within(path):
 p=os.path.realpath(os.path.join(root,path))
 if os.path.commonpath([root,p])!=root:raise ValueError('Path leaves project root')
 return p
p=within(q.get('path','.'));op=q['op'];out={}
def content(path,limit=4*1024*1024):
 if os.path.getsize(path)>limit:raise ValueError('File exceeds %d MB limit' % (limit//(1024*1024)))
 with open(path,'rb') as f:b=f.read(limit+1)
 if len(b)>limit:raise ValueError('File exceeds %d MB limit' % (limit//(1024*1024)))
 return b
def git(args):
 r=subprocess.run(['git','-C',root,*args],capture_output=True,timeout=90,env={**os.environ,'GIT_TERMINAL_PROMPT':'0','GIT_PAGER':'cat'})
 s=r.stdout+r.stderr
 if len(s)>2*1024*1024:s=s[:2*1024*1024]+b'\n[output truncated]'
 return {'code':r.returncode,'output':s.decode('utf-8','replace')}
def clone():
 import re,ctypes,errno,signal
 url=q['url'];folder=q['folder']
 match=re.fullmatch(r'(?:https://([a-z0-9.-]+)/|git@([a-z0-9.-]+):|ssh://git@([a-z0-9.-]+)/)([A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+)',url)
 if not match or len(url)>512 or (match[1] or match[2] or match[3]) not in q['allowed'] or any(x in ('.','..') or x.startswith('-') for x in match[4].split('/')):
  raise ValueError('Invalid repository')
 if q['root'] not in q['allowedRoots'] or not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}',folder):raise ValueError('Invalid destination')
 os.chdir(root)
 if os.path.lexists(folder):return {'exists':True}
 # Keep partial checkouts private. Publish using Linux RENAME_NOREPLACE, even for empty directories.
 rename=ctypes.CDLL(None,use_errno=True).renameat2
 env={k:os.environ[k] for k in ('HOME','PATH','SSH_AUTH_SOCK','LANG') if k in os.environ}
 env.update(GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null',GIT_TERMINAL_PROMPT='0',
            GIT_ALLOW_PROTOCOL='https:ssh',GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no')
 with tempfile.TemporaryDirectory(prefix='.raw-clone-',dir='.') as tmp:
  stage=os.path.join(tmp,'checkout')
  cmd=['git','-c','http.followRedirects=false','-c','core.hooksPath=/dev/null','clone','--no-recurse-submodules','--template=','--',url,stage]
  with subprocess.Popen(cmd,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True) as child:
   try:code=child.wait(timeout=90)
   except subprocess.TimeoutExpired:
    os.killpg(child.pid,signal.SIGKILL)
    raise ValueError('Clone timed out')
  if code:raise ValueError('Git clone failed')
  if rename(-100,os.fsencode(stage),-100,os.fsencode(folder),1):
   if ctypes.get_errno()==errno.EEXIST:return {'exists':True}
   raise ValueError('Cannot publish clone')
 return {'cloned':True}
def acp_update():
 import fcntl,re,shutil
 from pathlib import Path
 kind=q['kind']
 if kind not in ('claude','hermes'):raise ValueError('Unknown adapter')
 base=Path.home()/'.local/share/raw'/kind
 binary=base/('launch' if kind=='claude' else 'source/.venv/bin/hermes')
 if str(binary)!=q['binary'] or not (base/'.ready').is_file() or base.resolve()!=base:
  return {'installed':None}
 releases=base/'.raw-releases'
 pattern=r'\d+\.\d+\.\d+' if kind=='claude' else r'[a-f0-9]{40}'
 def installed():
  if binary.is_symlink():
   dest=binary.resolve()
   if dest.name!='run' or dest.parent.parent!=releases:raise ValueError('Custom agent launcher')
   version=(dest.parent/'version').read_text().strip()
  elif kind=='claude':
   version=json.loads((base/'node_modules/@agentclientprotocol/claude-agent-acp/package.json').read_text())['version']
  else:
   marker=base/'.raw-commit'
   if not marker.is_file():raise ValueError('Hermes revision unknown. Verify the installed source before upgrading.')
   version=marker.read_text().strip()
  if not re.fullmatch(pattern,version):raise ValueError('Unknown installed release')
  return version
 if q['step']=='check':return {'installed':installed()}
 target=q['target']
 if q['step']!='install' or not re.fullmatch(pattern,target):raise ValueError('Unexpected release')
 releases.mkdir(mode=0o700,exist_ok=True)
 if releases.resolve()!=releases:raise ValueError('Unexpected package path')
 with open(base/'.raw-update.lock','a') as lock:
  fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  if installed()!=q['current']:raise ValueError('Agent version changed')
  stage=Path(tempfile.mkdtemp(dir=releases))
  def run(args,cwd=stage):
   subprocess.run(args,cwd=cwd,timeout=360,check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  try:
   if kind=='claude':
    run(['npm','install','--prefix',str(stage),'--ignore-scripts','--include=optional','--no-audit','--no-fund','node-linux-x64@24.18.0','@agentclientprotocol/claude-agent-acp@'+target])
    modules=stage/'node_modules'
    if json.loads((modules/'@agentclientprotocol/claude-agent-acp/package.json').read_text())['version']!=target:raise ValueError('Incorrect package version')
    run([modules/'node-linux-x64/bin/node','--check',modules/'.bin/claude-agent-acp'])
    if not os.access(modules/'@anthropic-ai/claude-agent-sdk-linux-x64/claude',os.X_OK):raise ValueError('Missing Claude executable')
    script='cd "$HOME/Repos"\nexec "$dir/node_modules/node-linux-x64/bin/node" "$dir/node_modules/.bin/claude-agent-acp" "$@"'
   else:
    run(['curl','-fsSL','--proto','=https','--proto-redir','=https','--max-time','120','https://codeload.github.com/NousResearch/hermes-agent/tar.gz/'+target,'-o','source.tgz'])
    source=stage/'source'
    source.mkdir()
    run(['tar','-xzf','../source.tgz','--strip-components=1','--no-same-owner','--no-same-permissions'],source)
    run([base/'uv','sync','--frozen','--python','3.14','--no-dev','--extra','acp'],source)
    run([source/'.venv/bin/hermes','acp','--check'],source)
    script='cd "$dir/source"\nexec "$dir/source/.venv/bin/hermes" "$@"'
   launcher=stage/'run'
   launcher.write_text('#!/bin/sh\nset -eu\ndir=$(dirname "$(readlink -f "$0")")\n'+script+'\n')
   launcher.chmod(0o700)
   (stage/'version').write_text(target+'\n')
   if installed()!=q['current']:raise ValueError('Agent changed during installation')
   os.link(binary,stage/'previous',follow_symlinks=False)
   (stage/'next').symlink_to(launcher)
   (stage/'next').replace(binary)
  except Exception:
   shutil.rmtree(stage,ignore_errors=True)
   raise
  return {'installed':target}
def codex_update():
 import fcntl,re
 from pathlib import Path
 home=Path.home()
 package=home/'.codex/packages/standalone'
 link=package/'current'
 executable=Path(q['binary'])
 def read_version(binary):
  text=subprocess.check_output([str(binary),'--version'],timeout=6,stderr=subprocess.DEVNULL,text=True).strip()
  match=re.fullmatch(r'codex-cli (\d+\.\d+\.\d+)',text)
  if not match:raise ValueError('Unrecognized Codex version')
  return match[1]
 def service():
  for cmd in [['systemctl','--user'],['systemctl']]:
   name='raw-codex.service' if len(cmd)>1 else 'codex-remote-control.service'
   try:
    pid=int(subprocess.check_output(cmd+['show',name,'-p','MainPID','--value'],timeout=4,stderr=subprocess.DEVNULL))
    proc=Path('/proc')/str(pid)
    if pid>1 and proc.stat().st_uid==os.getuid() and (proc/'exe').resolve().parent.parent.parent==package/'releases':
     return read_version(proc/'exe'),cmd,name,pid
   except (OSError,ValueError,subprocess.SubprocessError):pass
  return None,None,None,None
 installed=read_version(executable)
 standalone=(executable==home/'.local/bin/codex' and executable.is_symlink() and
  os.readlink(executable)==str(link/'bin/codex') and link.is_symlink() and
  link.resolve().parent==package/'releases' and package.resolve()==package)
 standard_socket=home/'.codex/app-server-control/app-server-control.sock'
 running,cmd,name,pid=service() if standalone and q.get('socket')==str(standard_socket) and standard_socket.is_socket() else (None,None,None,None)
 if q['step']=='check':return dict(installed=installed,running=running,standalone=standalone)
 target=q['target']
 if not standalone or not re.fullmatch(r'\d+\.\d+\.\d+',target):raise ValueError('Unsupported standalone installation')
 with open(package/'install.lock','a') as lock:
  fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  old=link.resolve()
  if q['step']=='restart':
   if not cmd or running!=q['current'] or installed!=target or running==target or service()[3]!=pid or read_version(executable)!=target:raise ValueError('Service changed. Check again.')
   restart=(cmd if '--user' in cmd else ['sudo','-n',*cmd])+['restart',name]
   subprocess.run(restart,check=True,timeout=40,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
   if service()[0]!=target:raise ValueError('Check the Codex service on the machine before retrying.')
   return dict(restarted=True)
  if q['step']!='install' or installed!=q['current'] or read_version(executable)!=installed:raise ValueError('Installation changed. Check again.')
  with tempfile.TemporaryDirectory(dir=package,prefix='.raw-update-') as directory:
   stage=Path(directory)
   installer=stage/'installer'
   subprocess.run(['curl','-fsSL','--proto','=https','--proto-redir','=https','--max-time','25','https://chatgpt.com/codex/install.sh','-o',str(installer)],check=True)
   dest=stage/'home'
   dest.mkdir()
   subprocess.run(['/bin/sh',str(installer)],env={'HOME':str(dest),'PATH':'/usr/local/bin:/usr/bin:/bin','CODEX_NON_INTERACTIVE':'1','CODEX_RELEASE':target},stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=180,check=True)
   source=(dest/'.codex/packages/standalone/current').resolve()
   if source.parent!=dest/'.codex/packages/standalone/releases' or read_version(source/'bin/codex')!=target or link.resolve()!=old:raise ValueError('Codex installation verification failed')
   new=package/'releases'/('raw-'+target+'-'+stage.name)
   source.rename(new)
   for path,value in [(package/'raw-previous',old),(link,new)]:
    temp=stage/'switch'
    temp.symlink_to(value)
    temp.replace(path)
   try:
    if read_version(executable)!=target:raise ValueError('Unexpected installed version')
   except Exception:
    temp.symlink_to(old)
    temp.replace(link)
    raise
   return dict(installed=target)
try:
 if not any(os.path.commonpath([os.path.realpath(r),root])==os.path.realpath(r) for r in q.get('allowedRoots',[])):raise ValueError('Project outside configured roots')
 if not os.path.isdir(root):raise ValueError('Project directory unavailable')
 if op=='clone':out=clone()
 elif op=='acpUpdate':out=acp_update()
 elif op=='codexUpdate':out=codex_update()
 elif op=='resources':
  import time,platform
  def counters():
   with open('/proc/stat') as f:values=list(map(int,f.readline().split()[1:9]))
   return sum(values),values[3]+values[4]
  start,idle=counters()
  time.sleep(0.35)
  end,rest=counters()
  with open('/proc/meminfo') as f:
   memory={line.split(':')[0]:int(line.split()[1])*1024 for line in f if line.startswith(('MemAvailable:','MemTotal:','SwapTotal:','SwapFree:'))}
  with open('/proc/uptime') as f:uptime=int(float(f.read().split()[0]))
  disk=os.statvfs(root)
  try:osname=platform.freedesktop_os_release()['PRETTY_NAME']
  except (AttributeError,OSError,KeyError):osname=platform.system()
  out={'os':osname[:100],'uptime':uptime,'cpus':os.cpu_count(),
       'cpu':max(0,min(100,round(100*(1-(rest-idle)/(end-start)),1))) if end>start else None,
       'memory':{'total':memory['MemTotal'],'available':memory['MemAvailable']},
       'swap':{'total':memory['SwapTotal'],'available':memory['SwapFree']},
       'disk':{'total':disk.f_blocks*disk.f_frsize,'available':disk.f_bavail*disk.f_frsize}}
 elif op=='attachPdf':
  data=base64.b64decode(q['data'],validate=True)
  if len(data)>20*1024*1024 or not data.startswith(b'%PDF-') or b'%%EOF' not in data[-4096:]:raise ValueError('Invalid or incomplete PDF')
  directory=tempfile.mkdtemp(prefix='.codex-pdf-',dir=root)
  path=os.path.join(directory,'attachment.pdf')
  with open(path,'xb') as f:f.write(data)
  out={'path':path}
 elif op=='projectInfo':
  out={}
  common=subprocess.run(['git','-C',root,'rev-parse','--path-format=absolute','--git-common-dir'],capture_output=True,text=True,timeout=15)
  if common.returncode==0:
   common_dir=os.path.realpath(common.stdout.strip())
   worktrees=subprocess.run(['git','-C',root,'worktree','list','--porcelain','-z'],capture_output=True,text=True,timeout=15)
   if worktrees.returncode==0:
    first=next((part[9:] for part in worktrees.stdout.split('\0') if part.startswith('worktree ')),None)
   else:
    # Older Git versions lack -z. Do not guess paths with C-style quoting.
    worktrees=subprocess.run(['git','-c','core.quotePath=false','-C',root,'worktree','list','--porcelain'],capture_output=True,text=True,timeout=15)
    first=next((part[9:] for part in worktrees.stdout.splitlines() if part.startswith('worktree ')),None)
    if first and first.startswith('"'):first=None
   allowed=lambda path:any(os.path.commonpath([os.path.realpath(r),path])==os.path.realpath(r) for r in q.get('allowedRoots',[]))
   if first:
    main=os.path.realpath(first)
    if allowed(common_dir) and allowed(main) and os.path.isdir(main):out={'repository':{'commonDir':common_dir,'root':main}}
 elif op=='directories':
  entries=[]
  for e in sorted(os.scandir(p),key=lambda x:x.name.lower()):
   try:
    if e.is_dir() and os.path.commonpath([root,os.path.realpath(e.path)])==root:entries.append({'name':e.name})
   except OSError:continue
  out={'entries':entries}
 elif op=='list':
  out={'entries':[{'name':e.name,'directory':e.is_dir(follow_symlinks=False),'symlink':e.is_symlink()} for e in sorted(os.scandir(p),key=lambda x:(not x.is_dir(follow_symlinks=False),x.name.lower()))][:2000]}
 elif op in ('artifactRead','artifactPage','artifactInfo') and os.path.isdir(p):
  out={'entries':[{'name':e.name,'directory':e.is_dir()} for e in sorted(os.scandir(p),key=lambda x:(not x.is_dir(),x.name.lower()))][:2000]}
 elif op=='artifactInfo':
  if not stat.S_ISREG(os.stat(p).st_mode):raise ValueError('Select a regular file')
 elif op in ('artifactPage','artifactDownload'):
  if not stat.S_ISREG(os.stat(p).st_mode):raise ValueError('Select a regular file')
  with open(p,'rb') as f:
   size=os.fstat(f.fileno()).st_size
   if op=='artifactDownload':
    output=sys.stdout.buffer
    start,end=0,size
    if q.get('range'):
     # Resolve the requested interval against the same open file we stream.
     first,last=q['range']
     start=min(size,int(first)) if first else max(0,size-int(last))
     if first and last:end=min(size,int(last)+1)
     f.seek(start)
    remaining=max(0,end-start)
    output.write(f'{size:020d}{start:020d}{remaining:020d}'.encode('ascii'))
    output.flush()
    while remaining:
     chunk=f.read(min(remaining,256*1024))
     if not chunk:sys.exit(1)
     output.write(chunk)
     remaining-=len(chunk)
    sys.exit(0)
   page=q['page']
   paged=size>(256*1024 if q.get('pageText') else 32*1024*1024)
   if paged:
    # Use fixed byte ranges and assign any split UTF-8 character to its starting page.
    start=page*256*1024
    if start>=size:raise ValueError('Page is outside the file')
    f.seek(start)
    data=f.read(256*1024+3)
    end=min(len(data),256*1024)
    while end<len(data) and data[end]&0xc0==0x80:end+=1
    begin=0
    while start and begin<min(end,3) and data[begin]&0xc0==0x80:begin+=1
    data=data[begin:end]
    out={'size':size,'page':page,'hasNext':start+end<size}
   else:
    data=f.read(size)
   out['data']=base64.b64encode(data).decode()
 elif op in ['read','artifactRead','imageRead']:
  b=content(p,32*1024*1024 if op in ['artifactRead','imageRead'] else 4*1024*1024);out={'data':base64.b64encode(b).decode(),'revision':hashlib.sha256(b).hexdigest()}
 elif op=='write':
  b=base64.b64decode(q['data'],validate=True)
  if len(b)>4*1024*1024:raise ValueError('File exceeds 4 MB limit')
  current=hashlib.sha256(content(p)).hexdigest() if os.path.exists(p) else None
  if current!=q.get('revision'):raise ValueError('File changed externally. Reload before saving.')
  mode=stat.S_IMODE(os.stat(p).st_mode) if os.path.exists(p) else 0o600
  fd,tmp=tempfile.mkstemp(prefix='.workspace-',dir=os.path.dirname(p))
  try:
   os.fchmod(fd,mode)
   with os.fdopen(fd,'wb') as f:f.write(b)
   os.replace(tmp,p)
  finally:
   if os.path.exists(tmp):os.unlink(tmp)
  out={'revision':hashlib.sha256(b).hexdigest()}
 elif op=='search':
  term=q['term'];matches=[]
  if len(term)<2:raise ValueError('Use at least two characters')
  for path,dirs,files in os.walk(root,followlinks=False):
   dirs[:]=[d for d in dirs if d not in ['.git','node_modules','.next','dist','target'] and not os.path.islink(os.path.join(path,d))]
   for name in files:
    f=os.path.join(path,name)
    if os.path.islink(f):continue
    rel=os.path.relpath(f,root)
    if term.lower() in rel.lower():matches.append({'path':rel,'line':0,'text':'Filename match'})
    try:
     if os.path.getsize(f)>256000:continue
     with open(f,encoding='utf8') as stream:
      for n,line in enumerate(stream,1):
       if term.lower() in line.lower():matches.append({'path':rel,'line':n,'text':line[:240].rstrip()})
       if len(matches)>=100:break
    except (UnicodeError,OSError):pass
    if len(matches)>=100:break
   if len(matches)>=100:break
  out={'matches':matches[:100]}
 elif op=='git':
  action=q['action'];value=q.get('value','')
  if action=='status':out=git(['status','--short','--branch'])
  elif action=='diff':out=git(['diff','--no-ext-diff','--no-textconv',*(['--cached'] if q.get('staged') else []),'--',q.get('path','.')])
  elif action=='branches':out=git(['branch','--format=%(refname:short)'])
  elif action in ['stage','unstage']:
   within(value)
   out=git((['add','--',value] if action=='stage' else ['restore','--staged','--',value]))
  elif action=='commit':
   if not value.strip():raise ValueError('Commit message required')
   out=git(['commit','-m',value])
  elif action=='checkout':
   if not value or value.startswith('-'):raise ValueError('Invalid branch')
   out=git(['switch','--',value])
  elif action=='branch':
   if not value or value.startswith('-'):raise ValueError('Invalid branch')
   out=git(['switch','-c',value])
  elif action=='fetch':out=git(['fetch'])
  elif action=='pull':out=git(['pull','--ff-only'])
  elif action=='push':out=git(['push'])
  else:raise ValueError('Unsupported Git operation')
 else:raise ValueError('Unsupported file operation')
 print(json.dumps(out))
except Exception as e:
 if op!='artifactDownload':print(json.dumps({'error':str(e)}))
 sys.exit(1)
