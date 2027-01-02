/** Read-only projection of CFM's actual {folderId:{parentId,displayName,sortOrder}}
 * and {presetName:folderId} storage. No mutation or recursive vendor traversal. */
export const CFM_PRESET_ALL = '';
export function buildCfmPresetTree(extensionSettings, presetNames, { maxDepth=12,maxNodes=512 }={}) {
    const raw=extensionSettings?.['ST-Char-Folder-Manager'];
    const tree=raw?.resourceFolderTree?.presets, assignments=raw?.presetGroups;
    if(!tree||typeof tree!=='object'||!assignments||typeof assignments!=='object')return null;
    const nodes=new Map();
    for(const id in tree){
        if(!Object.hasOwn(tree,id))continue;
        if(nodes.size>=Math.min(1024,Math.max(1,maxNodes)))break;
        const node=tree[id];if(!id||id.length>256||!node||typeof node!=='object')continue;
        nodes.set(id,{id,parent:typeof node.parentId==='string'?node.parentId:'',name:String(node.displayName||id).slice(0,256),order:Number(node.sortOrder)||0});
    }
    if(!nodes.size)return null;
    const paths=new Map();
    for(const [id] of nodes){
        const path=[],seen=new Set();let cursor=id,valid=true;
        while(cursor){
            if(seen.has(cursor)||path.length>=Math.min(32,Math.max(1,maxDepth))||!nodes.has(cursor)){valid=false;break;}
            seen.add(cursor);path.unshift(cursor);cursor=nodes.get(cursor).parent;
        }
        if(valid)paths.set(id,path);
    }
    const buckets=new Map(), ungrouped=[];
    for(const name of presetNames||[]){
        const id=Object.hasOwn(assignments,name)&&typeof assignments[name]==='string'?assignments[name]:'';
        const path=paths.get(id);
        if(!path){ungrouped.push(name);continue;}
        for(const ancestor of path){
            if(!buckets.has(ancestor))buckets.set(ancestor,[]);
            buckets.get(ancestor).push(name);
        }
    }
    if(!buckets.size)return null;
    const groups=[...buckets].map(([id,names])=>({id,name:paths.get(id).map(key=>nodes.get(key).name).join(' / '),count:names.length,order:nodes.get(id).order,names}));
    groups.sort((a,b)=>a.order-b.order||a.name.localeCompare(b.name,'zh-CN'));
    return {groups,ungrouped,presetNames:[...presetNames]};
}
export function filterCfmPresets(model, groupId, presetNames) {
    if(!model||!groupId)return presetNames;
    return model.groups.find(g=>g.id===groupId)?.names||presetNames;
}
