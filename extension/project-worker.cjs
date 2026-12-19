'use strict';
const fs=require('fs');
const path=require('path');
const {createHash}=require('crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
const slash=s=>s.replace(/\\/g,'/');

function checkTypes(ts,root,patch) {
  const relative=file=>slash(path.relative(root,file));
  const config=path.join(root,'tsconfig.json');
  const reads=new Map();
  const read=file=>{
    const name=relative(file);
    const text=ts.sys.readFile(file);
    if(text!==undefined)reads.set(name,hash(text));
    return name===patch?.file?patch.text:text;
  };
  const configResult=ts.readConfigFile(config,read);
  const parsed=ts.parseJsonConfigFileContent(configResult.config||{}, {...ts.sys,readFile:read},root,
    {noEmit:true,incremental:false,skipLibCheck:true},config);
  const options={...parsed.options,noEmit:true};
  const host=ts.createCompilerHost(options);
  host.readFile=read;
  host.writeFile=()=>{throw Error('Unexpected compiler output')};
  const program=ts.createProgram(parsed.fileNames,options,host);
  const checker=program.getTypeChecker();
  const diagnostics=[configResult.error,...parsed.errors,...ts.getPreEmitDiagnostics(program)].filter(Boolean);
  const declaration='temp/declarations/cc.d.ts';
  if(!fs.existsSync(path.join(root,declaration)))diagnostics.push({code:6053,messageText:'Missing '+declaration});
  const files=program.getSourceFiles().filter(f=>!f.isDeclarationFile && relative(f.fileName).startsWith('assets/'));
  if(!files.length)diagnostics.push({code:18003,messageText:'No assets source files in compiler inputs.'});
  function location(file,start=0){
    if(!file)return {};
    const pos=file.getLineAndCharacterOfPosition(start);
    return {file:relative(file.fileName),line:pos.line+1,column:pos.character+1};
  }
  const details=diagnostics.map(d=>{
    const refs=(d.relatedInformation||[]).map(r=>location(r.file,r.start));
    if(d.file && d.start!==undefined){
      const token=ts.getTokenAtPosition(d.file,d.start);
      let symbol=checker.getSymbolAtLocation(token);
      if(symbol && symbol.flags & ts.SymbolFlags.Alias)symbol=checker.getAliasedSymbol(symbol);
      for(const decl of symbol?.declarations||[])refs.push(location(decl.getSourceFile(),decl.getStart()));
    }
    return {code:d.code,...location(d.file,d.start),message:ts.flattenDiagnosticMessageText(d.messageText,' ').slice(0,800),related:refs.slice(0,5)};
  });
  const imports=[];
  for(const f of files)for(const stmt of f.statements){
    if(!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier))continue;
    const dependency=checker.getSymbolAtLocation(stmt.moduleSpecifier)?.declarations?.[0]?.getSourceFile();
    if(dependency)imports.push([relative(dependency.fileName),relative(f.fileName)]);
  }
  const incomplete=details.some(d=>[5083,6053,2688,18003].includes(d.code)||d.code===2307 && /'cc'/.test(d.message));
  return {compiler:ts.version,environment:incomplete?'incomplete':'ready',checked:files.length,diagnostics:details,
    imports,sourceFiles:new Set(files.map(f=>relative(f.fileName))),digest:hash(JSON.stringify([...reads].sort()))};
}

function analyze({root,compiler,mode,patch,previous,asset}) {
  const ts=require(compiler);
  const {scan}=require('./project-index.cjs');
  const index=scan(ts,root,previous,patch);
  const types=mode==='validate'?null:checkTypes(ts,root,patch);
  const target=asset?.replace(/^db:\/\//,'');
  const affected=new Set(target?[target]:[]);
  if(target)for(let size=-1;size!==affected.size;){
    size=affected.size;
    for(const [dep,user] of [...(types?.imports||[]),...index.edges])if(affected.has(dep))affected.add(user);
  }
  const issues=index.issues.filter(i=>!target || affected.has(i.file) || i.evidence?.files?.includes(target));
  const diagnostics=types?.diagnostics||[];
  const revision=hash(JSON.stringify([index.digest,types?.digest,ts.version]));
  const details=target?index.entries[target]:undefined;
  const report={revision,compiler:ts.version,scanned:index.scanned,skipped:index.skipped,
    scope:'Saved assets only. Dynamic loads, inherited handlers, nested Prefab overrides and external bundles require review.',
    ...(target?{affected:[...affected],classes:details?.classes,sourceRevision:details?.hash}:{}),
    ...(types?{environment:types.environment,checked:types.checked,noEmit:true,diagnosticCount:diagnostics.length,
      included:target?types.sourceFiles.has(target):undefined}:{}),
    issueCount:issues.length,errors:issues.filter(i=>i.severity==='error').length};
  report.passed=!report.errors && !index.skipped.length && !diagnostics.length && report.included!==false;
  return {report,issues,diagnostics,entries:index.entries};
}

if(require.main===module){
  process.on('disconnect',()=>process.exit(0));
  process.once('message',args=>{
    try{process.send({result:analyze(args)},()=>process.exit(0))}
    catch(error){process.send({error:error.message},()=>process.exit(1))}
  });
}
module.exports={analyze,checkTypes};
