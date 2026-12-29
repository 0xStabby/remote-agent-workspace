"""Read-only repository inspection over RAW's authenticated SSH transport."""
import base64
import json
import os
import posixpath
import re
import stat
import subprocess
import sys
from urllib.parse import unquote

req = json.load(sys.stdin)
root = os.path.realpath(req['root'])
view = req.get('view', 'committed')
path = req.get('path', '')
offset = req.get('offset', 0)
limit = 4 * 1024 * 1024
env = dict(os.environ, GIT_OPTIONAL_LOCKS='0', GIT_LITERAL_PATHSPECS='1',
           GIT_TERMINAL_PROMPT='0', GIT_NO_LAZY_FETCH='1', GIT_NO_REPLACE_OBJECTS='1',
           LC_ALL='C', GIT_PAGER='cat', GIT_ALLOW_PROTOCOL='')
command = ['git', '-C', root, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
           '-c', 'color.ui=false', '-c', 'log.showSignature=false', '-c', 'diff.ignoreSubmodules=all']


def git(*args, optional=False, cap=16*1024*1024):
    with subprocess.Popen(command + list(args), env=env, stdout=subprocess.PIPE,
                          stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as proc:
        data = proc.stdout.read(cap + 1)
        if len(data) > cap:
            proc.kill()
            raise ValueError('Git output exceeds the preview limit. Narrow the selection.')
        if proc.wait() and not optional:
            raise ValueError('Git could not read this selection. Refresh or check repository access.')
        return data


def text(*args, **kwargs):
    return git(*args, **kwargs).decode('utf8', 'replace').rstrip('\n')


def records(data):
    return data.rstrip(b'\0').decode('utf8').split('\0') if data else []


def check(name):
    if any(part in ('', '.', '..', '.git') for part in name.split('/')) or '\0' in name:
        raise ValueError('Invalid repository path')


def working(name, read):
    # Resolve each component without following symlinks, including during a checkout.
    check(name)
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in name.split('/')[:-1]:
            new = os.open(part, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = new
        leaf = name.split('/')[-1]
        info = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
        if not read:
            return info
        if stat.S_ISLNK(info.st_mode):
            return os.fsencode(os.readlink(leaf, dir_fd=fd))
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            raise ValueError('Only regular files up to 4 MiB can be previewed')
        with os.fdopen(os.open(leaf, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd),'rb') as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                raise ValueError('File changed')
            data = f.read(limit+1)
            if len(data) > limit:
                raise ValueError('File grew beyond preview limit')
            return data
    finally:
        os.close(fd)


def manifest(rev):
    files = {}
    if view == 'committed':
        if not rev:
            return files
        rows = records(git('ls-tree','-rlz',rev))
    else:
        rows = records(git('ls-files','--stage','-z'))
    for row in rows:
        meta, name = row.split('\t',1)
        if view == 'committed':
            mode, _, oid, size = meta.split()
            files[name] = (mode, oid, int(size) if size != '-' else 0)
        else:
            mode, oid, stage = meta.split()
            if stage != '0' and view == 'staged':
                raise ValueError('Resolve index conflicts before previewing the next commit.')
            files[name] = (mode,oid,0)
    if view == 'staged' and files:
        # An intent-to-add path has an empty index blob but will not be committed.
        invisible=set(records(git('diff','--cached','--name-only','-z','--ita-visible-in-index','--no-renames','--')))-set(records(git('diff','--cached','--name-only','-z','--ita-invisible-in-index','--no-renames','--')))
        for name in invisible:
            files.pop(name,None)
        sizes = subprocess.run(command+['cat-file','--batch-check=%(objectsize)'],env=env,
            input=''.join(v[1]+'\n' for v in files.values()).encode(),stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,check=True,timeout=35).stdout.splitlines()
        for name, size in zip(files,sizes):
            mode, oid, _ = files[name]
            files[name] = (mode,oid,int(size) if size.isdigit() else 0)
    if view == 'working':
        for name in records(git('ls-files','-z','--others','--exclude-standard')):
            files[name] = ('',None,0)
        for name in list(files):
            try:
                info = working(name,False)
            except (FileNotFoundError,NotADirectoryError):
                del files[name]
                continue
            if stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
                files[name] = ('120000' if stat.S_ISLNK(info.st_mode) else '100644',None,info.st_size)
            elif files[name][0] != '160000':
                del files[name]
    return files


def content(files,name):
    if name not in files:
        raise ValueError('File is absent from this snapshot')
    mode, oid, size = files[name]
    if mode == '160000':
        return ('Submodule commit '+oid).encode()
    if size > limit:
        raise ValueError('Preview is limited to 4 MiB per file')
    return git('cat-file','blob',oid,cap=limit) if oid else working(name,True)


def log(rev, name='', start=0, count=31):
    if not rev:
        return []
    fields = ['id','author','date','subject']
    data = git('log','--no-notes','-z','--format=%H%x00%an%x00%aI%x00%s',
               '--skip='+str(start),'-n',str(count),*(['--follow'] if name else []),rev,
               '--',*([name] if name else []))
    values = data.decode('utf8','replace').rstrip('\0').split('\0') if data else []
    return [dict(zip(fields,values[i:i+4])) for i in range(0,len(values),4)]


def changes(args):
    rows = records(git(*args,'--no-renames','--no-ext-diff','--no-textconv','--name-status','-z','--'))
    return [{'status':s,'path':p} for s,p in zip(rows[::2],rows[1::2])]


def patch(args):
    return text(*args,'--no-renames','--no-ext-diff','--no-textconv','--no-color',
                '--patch','--',path,cap=2*1024*1024)


def browse():
    if not any(os.path.commonpath([os.path.realpath(r),root]) == os.path.realpath(r)
               for r in req['allowedRoots']):
        raise ValueError('Project outside configured roots')
    if text('rev-parse','--is-inside-work-tree',optional=True) != 'true' or text('rev-parse','--show-prefix'):
        raise ValueError('Choose a project at the root of a Git checkout.')
    if path:
        check(path)
    action = req['action']
    head = text('rev-parse','--verify','HEAD',optional=True)
    rev = req.get('rev') or head
    if rev and (not re.fullmatch('[a-f0-9]{40}|[a-f0-9]{64}',rev) or text('cat-file','-t',rev)!='commit'):
        raise ValueError('Invalid commit')
    if view != 'committed':
        rev = head
    if action == 'overview':
        refs = text('for-each-ref','--format=%(objectname) %(refname:short)','refs/heads','refs/remotes')
        if req.get('branch'):
            rev=next((r.split(' ',1)[0] for r in refs.splitlines() if r.split(' ',1)[1]==req['branch']),None)
            if not rev:
                raise ValueError('Branch no longer exists')
        return dict(head=head,branch=text('symbolic-ref','--short','HEAD',optional=True),
                    branches=[dict(zip(['id','name'],line.split(' ',1))) for line in refs.splitlines()],
                    count=int(text('rev-list','--count',rev)) if rev else 0,
                    latest=log(rev,count=1),rev=rev)
    if action == 'history':
        rows = log(rev,path,offset)
        return dict(commits=rows[:30],more=len(rows)>30)
    if action == 'blame':
        if not rev or not path:
            raise ValueError('Select a committed file')
        lines = []
        for line in text('blame','--line-porcelain',rev,'--',path,cap=6*1024*1024).split('\n'):
            if re.match('^[a-f0-9]{40,64} ',line):
                oid = line.split()[0]
            elif line.startswith('author '):
                author = line[7:]
            elif line.startswith('\t'):
                lines.append(dict(id=oid,author=author,text=line[1:]))
        return dict(lines=lines)
    if action == 'changes':
        return dict(staged=changes(['diff','--cached']),unstaged=changes(['diff']),
                    untracked=[dict(path=p,status='?') for p in records(git('ls-files','--others','--exclude-standard','-z'))])
    if action == 'commit':
        args = ['show','--format=','--first-parent',rev]
        return dict(files=changes(args),message=text('log','-1','--format=%B',rev))
    if action == 'patch':
        group=req['group']
        if group == 'untracked':
            if path not in records(git('ls-files','--others','--exclude-standard','-z','--',path)):
                raise ValueError('File is no longer untracked')
            raw=working(path,True)
            lines=raw.decode('utf8','replace').splitlines()
            return dict(diff='Binary file' if b'\0' in raw else
                        '@@ -0,0 +1,%d @@\n'%len(lines)+'\n'.join('+'+x for x in lines))
        args={'commit':['show','--format=','--first-parent',rev],'staged':['diff','--cached'],'unstaged':['diff']}
        return dict(diff=patch(args[group]))
    files=manifest(rev)
    if action=='review':
        return review(files,rev)
    if action=='file':
        if path not in files and any(name.startswith(path+'/') for name in files):
            return dict(folder=True)
        return dict(data=base64.b64encode(content(files,path)).decode(),mode=files[path][0])
    if action!='tree':
        raise ValueError('Unknown operation')
    prefix=path+'/' if path else ''
    entries={}
    for name,(mode,_,size) in files.items():
        if name.startswith(prefix):
            child,sep,_=name[len(prefix):].partition('/')
            entries[child]=dict(name=child,folder=bool(sep),size=0 if sep else size,mode=mode)
    if path and not entries:
        raise ValueError('Directory is absent from this snapshot')
    rows=sorted(entries.values(),key=lambda r:(not r['folder'],r['name'].lower()))
    readme=next((prefix+r['name'] for r in rows if not r['folder'] and r['name'].lower() in
                 ('readme.md','readme.markdown','readme')),None)
    # Bound the history walk even on repositories with years of activity.
    if rev:
        history=git('log','-n','100','--format=%x00%H%x00%s','--name-only','--no-renames','-z',
                    rev,'--',*([path] if path else []),cap=12*1024*1024)
        last={}
        for block in history.split(b'\0\0'):
            parts=block.lstrip(b'\0').decode('utf8','replace').split('\0')
            if len(parts)<3:continue
            for filename in parts[2:]:
                name=filename.lstrip('\n')[len(prefix):].split('/')[0]
                if name in entries and name not in last:
                    last[name]=True
                    entries[name].update(subject=parts[1],commit=parts[0])
    return dict(entries=rows,total=len(files),readme=readme)


RULES = {
    'Possible credential': re.compile(r'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[\w]{32,}|github_pat_[\w]{40,}|AKIA[A-Z0-9]{16}|sk-[\w-]{24,})|(?:password|api[_-]?key|secret|access[_-]?token)\s*[=:]\s*["\']?[a-zA-Z0-9_+./=-]{12,}(?=["\'\s,;]|$)',re.I),
    'Possible phone number': re.compile(r'(?<!\d)(?:\+1[ .-]?)?\(?[2-9]\d{2}\)?[ .-][2-9]\d{2}[ .-]\d{4}(?!\d)'),
    'Email address': re.compile(r'[\w.+-]{1,90}@(?![\w.-]*noreply\.github\.com\b|(?:[\w-]+\.)*example\.(?:org|net|com)\b|[\w.-]+\.invalid\b)[\w.-]+\.[A-Za-z]{2,}\b'),
    'Internal host or local path': re.compile(r'\b[\w-]+\.(?:local|internal|lan)\b(?!\.)|\b(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+\b|/(?:home|Users)/(?!(?:dev|example|test|user)/)[\w.-]+/'),
}
LINK = re.compile(r'''!?\[[^\]]*\]\(<?([^ >)\n]+)|(?:href|src)=["']([^"']+)''',re.I)


def review(files,rev):
    issues=[]
    skipped=0
    scanned=0
    remaining=64*1024*1024
    def issue(kind,name,where,line=None):
        if len(issues)<300:
            issues.append(dict(kind=kind,path=name,where=where,line=line))
    def inspect(name,where,body):
        if b'\0' in body:
            return
        value=body.decode('utf8','replace')
        for label,pattern in RULES.items():
            match=pattern.search(value)
            if match:
                issue(label,name,where,value.count('\n',0,match.start())+1)
        if where=='Snapshot' and re.search(r'(^|/)readme\.md(own)?$',name,re.I):
            for match in LINK.finditer(value):
                url=match[1] or match[2]
                if re.match(r'^(?:[\w+.-]+:|//|#)',url):
                    continue
                target=unquote(re.split('[?#]',url)[0])
                target=posixpath.normpath(posixpath.join(posixpath.dirname(name),target)).lstrip('/')
                if target!='.' and target not in files and not any(f.startswith(target+'/') for f in files):
                    issue('Missing README target',name,where,value.count('\n',0,match.start())+1)
    def filename(name,where):
        if re.search(r'(^|/)(?:\.env(?:\..*)?|id_(?:rsa|ed25519)|.*\.(?:pem|key|tfstate|sqlite)|config\.local\.json)$',name,re.I):
            issue('Check sensitive filename',name,where)
        if re.search(r'(^|/)(node_modules|dist|target|__pycache__|coverage|\.terraform|build)/|\.(?:log|pyc)$',name):
            issue('Generated artifact',name,where)
    if not any(n.lower() in ('readme','readme.md','readme.markdown') for n in files):
        issue('Missing root README','','Snapshot')
    if not any(re.fullmatch(r'(?:licen[cs]e|copying)(?:\..+)?',n,re.I) for n in files):
        issue('Missing root license','','Snapshot')
    objects={}
    historical={}
    for name,(mode,oid,size) in files.items():
        filename(name,'Snapshot')
        if size>=10*1024*1024:
            issue('Large file (10 MiB or more)',name,'Snapshot')
        if mode=='160000':
            skipped+=1
        elif oid:
            objects.setdefault(oid,[]).append(name)
        elif size<=1024*1024 and size<=remaining:
            try:
                data=working(name,True)
                inspect(name,'Snapshot',data)
                remaining-=len(data)
                scanned+=1
            except (ValueError,OSError):
                skipped+=1
        else:
            skipped+=1
    commits=0
    if rev:
        for row in text('rev-list','--objects',rev).splitlines():
            oid,_,name=row.partition(' ')
            objects.setdefault(oid,[])
            if name:
                historical[oid]=name
            if name and name not in files:
                filename(name,'History')
    # Check sizes before asking Git to materialize a blob. Never send matched text.
    if objects:
        rows=subprocess.run(command+['cat-file','--batch-check'],env=env,
            input=('\n'.join(objects)+'\n').encode(),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
            timeout=35,check=True).stdout.splitlines()
        with subprocess.Popen(command+['cat-file','--batch'],env=env,stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as proc:
            try:
                for row in rows:
                    fields=row.decode().split()
                    if len(fields)!=3:
                        skipped+=1
                        continue
                    oid,kind,size=fields
                    size=int(size)
                    if kind not in ('commit','blob'):
                        continue
                    if size>min(remaining,1024*1024) or scanned>=15000:
                        skipped+=1
                        continue
                    proc.stdin.write((oid+'\n').encode())
                    proc.stdin.flush()
                    if proc.stdout.readline().strip()!=row:
                        raise ValueError('Repository changed during review')
                    data=proc.stdout.read(size)
                    if proc.stdout.read(1)!=b'\n':
                        raise ValueError('Incomplete Git object')
                    remaining-=size
                    scanned+=1
                    if kind=='commit':
                        commits+=1
                    if objects[oid]:
                        for name in objects[oid]:
                            inspect(name,'Snapshot',data)
                    else:
                        inspect(historical.get(oid,kind)+' · '+oid[:12],'History',data)
            finally:
                proc.stdin.close()
    issues.sort(key=lambda i: (i['kind']!='Possible credential', i['where']!='Snapshot',i['kind']))
    return dict(issues=issues,scanned=scanned,commits=commits,skipped=skipped,capped=len(issues)>=300)


try:
    import signal
    signal.alarm(75)
    print(json.dumps(browse()))
except (OSError,subprocess.SubprocessError,UnicodeError):
    print(json.dumps({'error':'Unable to read repository. Check access and UTF-8 filenames.'}))
except ValueError as exc:
    print(json.dumps({'error':str(exc)}))
