// extension-mcpbridge-id
// EasyEDA Standard. The packer substitutes the pairing placeholder for a local build.
(function () {
    'use strict';
    var key = '__PAIR__';
    var paired = /^[a-f0-9]{64}$/.test(key);
    var url = 'ws://127.0.0.1:3579/' + (paired ? 'editor/' + key : 'easyeda-std/ws');
    var clientId = 'std-' + Math.random().toString(36).slice(2);
    var version = '0.4.0', connection = 0;
    var ws, timer, heartbeat, delay = 1000, status = 'offline';
    var allowed = ['getSource','applySource','getSelectedIds','insertShape','moveObjs','delete','unitConvert'];

    function documentOf(source) {
        return typeof source === 'string' ? JSON.parse(source) : source;
    }

    // Fixed operations, no remote JavaScript, selector, URL or arbitrary command input.
    var activeJob = false;
    function check(ok, why) { if (!ok) throw Error(why); }
    function readDoc() { return documentOf(api('getSource',{type:'json'})); }
    // Identity is separate from the design. PCB getSource in Standard 6.5.61
    // omits head.uuid. Never insert the tab's ID into the design itself.
    var kinds=['1','2','3','4','13','14'];
    var sessionTabs=new WeakMap(), nextTab=0;
    function activeTab() {
        var selector='#tabbar .tabbar-tab.active[tabid]';
        var tabs=typeof document!=='undefined' && document.querySelectorAll
            ? document.querySelectorAll(selector) : typeof $==='function' ? $(selector) : [];
        check(tabs.length<=1,'Ambiguous active document');
        return tabs.length ? tabs[0] : null;
    }
    function identity(doc) {
        check(doc && doc.head && kinds.includes(String(doc.head.docType)), 'Unexpected document type');
        var type=String(doc.head.docType), uuid=doc.head.uuid||null;
        var tab=activeTab(), tabId=tab && tab.getAttribute('tabid');
        var title=api('getActiveFileTitle') || '';
        if(!uuid){
            check(type!=='1' && tab && tabId && title,'Missing active document identity');
            // A temporary tab can still be pinned to its actual DOM instance.
            check(/^[\w.-]{1,128}$/.test(tabId),'Invalid tab identity');
        }
        if(tab&&!sessionTabs.has(tab))sessionTabs.set(tab,++nextTab);
        return {id:uuid||tabId,uuid:uuid,type:type,title:title,tabId:tabId||null,
            session:clientId+'-'+connection+'-'+(tab?sessionTabs.get(tab):0)};
    }
    function checkedDoc(opts, types) {
        var doc=readDoc();
        check(doc && doc.head && types.includes(String(doc.head.docType)), 'Unexpected document type');
        if(!doc.head.uuid && String(doc.head.docType)==='3'){
            var id=identity(doc).id;
            check(id===opts.expectDocument,'Wrong active document');
            return Object.assign({},doc.head,{uuid:id});
        }
        check(doc.head.uuid && doc.head.uuid === opts.expectDocument, 'Wrong active document');
        return doc.head;
    }
    function snapshot(){
        var doc=documentOf(api('getSource',{type:'compress'}));
        var target=identity(doc);
        check(Array.isArray(doc.shape) && doc.shape.every(function(s){return typeof s==='string';}),'Expected a shape document');
        return {target:target,doc:doc};
    }
    function checkTarget(q,t) {
        var p=q.target;
        check(p && p.id===t.id && p.type===t.type && p.uuid===t.uuid && p.tabId===t.tabId &&
            p.session===t.session && p.title===t.title,'Active document or connection changed');
    }
    async function documentRequest(q) {
        var s=snapshot(),t=s.target;
        if(q.action==='documentInfo')return t;
        if(q.action==='documentSnapshot'){
            if(q.target)checkTarget(q,t);
            return s;
        }
        checkTarget(q,t);
        check(q.apply===true && typeof q.before==='string' && JSON.stringify(s.doc)===q.before,
            'Missing confirmation or stale document');
        if(q.action==='saveDocument'){
            runCmd('file_save');
            return {submitted:true,target:t,cloudSaveConfirmed:false};
        }
        check(q.action==='applyDocument' && q.createNew===false && typeof q.source==='string','Expected in-place write');
        var next=JSON.parse(q.source);
        check(next && next.head && String(next.head.docType)===t.type && (next.head.uuid||null)===t.uuid &&
            Array.isArray(next.shape) && next.shape.length && next.shape.every(function(s){return typeof s==='string';}),
            'Invalid replacement or wrong target');
        check(JSON.stringify(next.head)===JSON.stringify(s.doc.head),'Document header cannot change');
        check(JSON.stringify(next)!==q.before,'Empty change');
        // No asynchronous boundary between final validation and the native call.
        await api('applySource',{source:q.source,createNew:false});
        var actual=snapshot();
        checkTarget(q,actual.target);
        check(JSON.stringify(actual.doc)!==q.before,'No observable document change');
        return {submitted:true,saved:false,target:actual.target,
            exactShapes:JSON.stringify(actual.doc.shape)===JSON.stringify(next.shape)};
    }
    function projectData() {
        var data = documentOf(api('getActiveProjectSchCompressStr',{uuid:true}));
        check(data && String(data.docType)==='5' && data.schematics && data.schematics.length,'Missing project');
        var seen = new Set();
        data.schematics.forEach(function(page){
            check(page.uuid && page.dataStr && !seen.has(page.uuid),'Incomplete or duplicate project page');
            seen.add(page.uuid);
        });
        check(seen.has(readDoc().head.uuid),'Active sheet missing from project');
        return data;
    }
    function tabLabel(el) { return el.find('.tabbar-label label').text().trim(); }
    function dirty(el) { return el.find('.tabbar-notsave').filter(function(){return $(this).css('display')!=='none';}).length>0; }
    function tabList() {
        var projects = [];
        $('#sub-tabbar > div[uuid]').each(function(){
            var box=$(this), id=box.attr('uuid'), pages=[];
            var top=$('#tabbar .tabbar-tab[tabid]').filter(function(){return $(this).attr('tabid')===id;});
            box.find('.tabbar-tab[uuid]').each(function(){
                var row=$(this);
                pages.push({uuid:row.attr('uuid'),title:tabLabel(row),dirty:dirty(row),selected:row.hasClass('active')});
            });
            if(pages.length) projects.push({uuid:id,title:tabLabel(top),dirty:dirty(top),active:top.hasClass('active'),pages:pages});
        });
        return projects;
    }
    function getTab(id) {
        var el=$('#sub-tabbar .tabbar-tab[uuid]').filter(function(){return $(this).attr('uuid')===id;});
        check(el.length===1,'Target sheet is not in an open project');
        return el;
    }
    function runCmd(cmd,args) { return api('doCommand',{cmd:cmd,args:args}); }
    function pause(ms){return new Promise(function(resolve){setTimeout(resolve,ms);});}
    async function until(fn,msg){
        var end=Date.now()+18000;
        do {var result=fn();if(result)return result;await pause(100);}while(Date.now()<end);
        throw Error(msg);
    }
    function libState() {
        var dlg=$('#dlgLibs'), shop=$('#dlgLibs-searchform .search-engine .btn[data-active="1"]').attr('data-type')==='lcsc';
        var cls=$('#dlgLibs-categories-classes .btn[data-active="1"]');
        var state={open:dlg.is(':visible'),engine:shop?'shop':'editor',keyword:$('#dlgLibs-keyword').val(),
            source:shop?'shop':cls.attr('for'),label:shop?'LCSC':cls.find('span.i18n').text().trim(),
            docType:shop?null:$('#dlgLibs-categories-types .btn[data-active="1"]').attr('data-doctype'),
            sources:[],types:[],items:[]};
        if(!state.open) return {open:false};
        $('#dlgLibs-categories-classes .btn[for]').each(function(){
            state.sources.push({source:$(this).attr('for'),name:$(this).find('span.i18n').text().trim(),visible:$(this).is(':visible')});
        });
        $('#dlgLibs-categories-types .btn[data-doctype]').each(function(){
            state.types.push({docType:$(this).attr('data-doctype'),name:$(this).text().trim(),visible:$(this).is(':visible')});
        });
        if(shop){
            var items=$('#shop_list').data('listData');
            if(items && $('#shop_list .addToCanvas').length) Object.values(items).slice(0,50).forEach(function(v){
                state.items.push({code:v.code||v.number,title:v.model||v.mpn,name:v.name,manufacturer:v.brandName||v.manufacturer,
                    footprint:v.standard||v.package,stock:v.stockNumber==null?v.stock:v.stockNumber,price:v.priceList||v.price,
                    componentAvailable:!!v.component});
            });
            state.message=$('#shop_list').text().trim().slice(0,120);
        }else{
            $('#dlgLibs-liblist tbody tr[data-uuid]').slice(0,80).each(function(){
                var row=$(this),fields={};
                row.find('td[data-name]').each(function(){
                    var key=$(this).attr('data-name'),value=$(this).text().trim();
                    if(value && key!=='__proto__')fields[key]=value.slice(0,240);
                });
                state.items.push({uuid:row.attr('data-uuid'),title:row.find('td .txt').first().text().trim(),fields:fields});
            });
            state.message=$('#dlgLibs-liblist tfoot .dlgLibs-message-tr:visible').text().trim().slice(0,120);
            state.loading=!!$('#dlgLibs-liblist tbody').data('loading');
        }
        return state;
    }
    async function library(q) {
        var dlg=$('#dlgLibs'), action=q.action;
        if(action==='libraryState')return libState();
        if(action==='libraryClose'){
            if(dlg.is(':visible'))dlg.dialog('close');
            return {open:dlg.is(':visible')};
        }
        if(!dlg.is(':visible'))runCmd('findLibs');
        await until(function(){return dlg.is(':visible');},'Library did not open');
        if(action==='libraryOpen')return libState();
        if(action==='shopPage'){
            check(libState().engine==='shop' && Number.isInteger(q.page) && q.page>0,'Open shop results first');
            var page=$('#lcsc-page-wrapper a[data-page]').filter(function(){return Number($(this).attr('data-page'))===q.page;});
            check(page.length===1 && page.is(':visible'),'Page not in visible range');
            page.trigger('click');
            await until(function(){return Number($('#lcsc-page-wrapper span.active').attr('data-page'))===q.page;},'Page not loaded');
            return libState();
        }
        if(action==='librarySelect'){
            var row=$('#dlgLibs-liblist tbody tr[data-uuid]').filter(function(){return $(this).attr('data-uuid')===q.target;});
            check(row.length===1 && row.is(':visible'),'Result not visible');
            row.trigger('click');
            return {requested:q.target, title:row.find('td .txt').first().text().trim(),placed:false};
        }
        check(action==='librarySearch' && typeof q.keyword==='string' && q.keyword.trim().length>=2 &&
            q.keyword.length<=100 && !/[<>\x00-\x1f]/.test(q.keyword),'Bad library search');
        check(['lcsc','easyeda','user','mine','SMT','following','shop'].includes(q.source),'Invalid library');
        check(['2','4','7','13','14','16'].includes(q.kind),'Invalid library kind');
        var input=$('#dlgLibs-keyword'), shop=q.source==='shop';
        check(input.is(':visible'),'Full library view required');
        var waitIdle=async function(){
            await pause(220);
            await until(function(){return !$('#dlgLibs-liblist tbody').data('loading');},'Library still busy');
        };
        await waitIdle();
        var engine=$('#dlgLibs-searchform .search-engine .btn[data-type="'+(shop?'lcsc':'easyeda')+'"]');
        input.val('');
        if(!engine.attr('data-active')) {check(engine.is(':visible'),'Search engine unavailable');engine.trigger('click');await waitIdle();}
        if(!shop){
            var kind=$('#dlgLibs-categories-types .btn[data-doctype="'+q.kind+'"]');
            check(kind.is(':visible'),'Library type unavailable');
            if(!kind.attr('data-active')){kind.trigger('click');await waitIdle();}
            var group=$('#dlgLibs-categories-classes .btn[for="'+q.source+'"]');
            check(group.is(':visible'),'Library source unavailable');
            if(!group.attr('data-active')){group.trigger('click');await waitIdle();}
            check(group.attr('data-active') && kind.attr('data-active'),'Library filter did not switch');
        }
        var results=shop?$('#shop_list'):$('#dlgLibs-liblist tbody');
        var changed=false, observer=new MutationObserver(function(){changed=true;});
        observer.observe(results[0],{childList:true,subtree:true});
        try {
            input.val(q.keyword);
            $('#dlgLibs-search').trigger('click');
            await waitIdle();
            await until(function(){
                if(!changed || !dlg.is(':visible'))return false;
                if(shop)return $('#shop_list .addToCanvas').length || !/loading|加载|载入|搜索中/i.test($('#shop_list').text());
                return !results.data('loading') && (results.children().length || $('#dlgLibs-liblist tfoot .dlgLibs-message-tr:visible').length);
            },'No fresh library response');
        } finally { observer.disconnect(); }
        var state=libState();
        check(state.open && state.keyword===q.keyword,'Library query changed');
        state.requestedSource=q.source;
        state.matched=state.source===q.source && (shop || state.docType===q.kind);
        if(!state.matched)state.items=[];
        return state;
    }
    async function exportNative(q) {
        var checkTarget=function(){checkedDoc(q,['1']);};
        checkTarget();
        var data=projectData(), sheets=data.schematics;
        var selected=getTab(q.expectDocument);
        check(selected.parent().find('.tabbar-tab').length===sheets.length,'Missing project sheets');
        check(!dirty(selected.parent()) && !dirty($('#tabbar .tabbar-tab.active')),'Save the project before native export');
        var formats=q.formats;
        check(Array.isArray(formats)&&formats.length && formats.length<=3 && new Set(formats).size===formats.length &&
            formats.every(function(f){return ['json','protel','pdf'].includes(f);}), 'Invalid export format');
        var net=$('#dlgNetlist'), pdf=$('#dlgExport');
        check(net.length===1 && pdf.length===1 && !net.is(':visible') && !pdf.is(':visible'),'Close existing export windows');
        function press(dlg){
            var b=dlg.dialog('getButton',0);
            check(b.length===1 && b.is(':visible') && !b.hasClass('l-btn-disabled'),'Export button unavailable');
            b.trigger('click');
        }
        if(formats.includes('json'))runCmd('export_easyEDA');
        if(formats.includes('protel')){
            checkTarget();runCmd('Netlist(protelPrj)');
            await until(function(){return net.is(':visible') && /^\s*\[/.test(net.find('textarea').val());},'Protel preview not ready');
            checkTarget();press(net);
            if(net.is(':visible'))net.dialog('close');
            await until(function(){return !net.is(':visible');},'Netlist still open');
        }
        if(formats.includes('pdf')){
            checkTarget();runCmd('export(filePdf)');
            await until(function(){return pdf.is(':visible') && $('#exportOption').val()==='filePdf';},'PDF dialog not ready');
            checkTarget();
            var rows=$('#exportSchTable tr > td > input[type="checkbox"]');
            check(rows.length===sheets.length && sheets.every(function(s,i){return s.uuid===rows[i].value;}),'PDF page order mismatch');
            var local=$('#dlgExport-SchExportMethod-local'), merged=$('#dlgExport-SchOptions-merged');
            check(local.length===1 && merged.length===1 && !local.is(':disabled') && !merged.is(':disabled') &&
                !rows.is(':disabled'),'Local PDF unavailable');
            local.prop('checked',true);merged.prop('checked',true);rows.prop('checked',true);
            $('#penWidthIncrease').val('0');
            check(local.is(':checked') && merged.is(':checked') && rows.filter(':checked').length===sheets.length &&
                $('#penWidthIncrease').val()==='0','PDF options mismatch');
            press(pdf);
        }
        return {requested:formats,title:data.title,pages:sheets.length,downloadVerified:false};
    }
    async function standardAction(q) {
        var action=q.action;
        if(action==='capabilities')return {version:version,id:'mcpbridge',jquery:typeof $==='function',
            documentProtocol:1,documentTypes:kinds.slice(),guarded:true,
            operations:['documentInfo','documentSnapshot','applyDocument','saveDocument','tabs','project','selection','switch','library','export','view','select','newSheet','rename','earlier','later','save','newSymbol','newFootprint','applyLibrary']};
        if(['documentInfo','documentSnapshot','applyDocument','saveDocument'].includes(action))return documentRequest(q);
        if(action==='tabs')return {projects:tabList()};
        if(action==='selection')return {ids:api('getSelectedIds')||[],title:api('getActiveFileTitle')};
        if(action==='project'){
            checkedDoc(q,['1']);return projectData();
        }
        if(action==='export')return exportNative(q);
        if(['libraryOpen','libraryState','libraryClose','librarySearch','librarySelect','shopPage'].includes(action))return library(q);
        var head=checkedDoc(q,action==='view'||action==='select'?kinds:['1','2','4']);
        if(action==='switch'){
            var dest=getTab(q.target);
            if(!dest.parent().is(':visible')){
                var top=$('#tabbar .tabbar-tab[tabid]').filter(function(){return $(this).attr('tabid')===dest.parent().attr('uuid');});
                check(top.length===1,'Project not found');
                top.trigger('click');
                await until(function(){return dest.parent().is(':visible');},'Project switch failed');
            }
            dest.trigger('click');
            await until(function(){
                try {return dest.hasClass('active') && readDoc().head.uuid===q.target;}catch(e){return false;}
            },'Sheet switch not confirmed');
            return {active:q.target,title:tabLabel(dest)};
        }
        if(action==='view'){
            check(['zoom(in)','zoom(out)','zoom(100)','fitview','findComponent','checkDRC','export_bom',
                'Netlist(spiceDoc)','Netlist(protelPrj)','export(filePdf)','export(fileSVG)','source(easyEDA)','footprintManager'].includes(q.command),'Unknown view');
            runCmd(q.command);return {requested:q.command};
        }
        if(action==='select'){
            check(Array.isArray(q.ids) && q.ids.length<=500 && q.ids.every(function(id){return /^[a-zA-Z0-9_-]{1,100}$/.test(id);}), 'Bad selection');
            if(q.ids.length)api('select',q.ids.join(','));else api('selectNone');
            return {ids:api('getSelectedIds')||[]};
        }
        check(q.apply===true,'Explicit apply required');
        if(action==='newSymbol'||action==='newFootprint'){
            runCmd(action==='newSymbol'?'new_schematicLib':'new_PCBLib');
            return {requested:action,saved:false};
        }
        if(action==='applyLibrary'){
            var next=documentOf(q.source);
            check(['2','4'].includes(String(head.docType)) && next && next.head && next.head.uuid===head.uuid &&
                String(next.head.docType)===String(head.docType) && Array.isArray(next.shape) && next.shape.length>0 &&
                next.shape.every(function(s){return typeof s==='string';}),'Wrong library document');
            var previous=documentOf(api('getSource',{type:'compress'}));
            check(JSON.stringify(previous)===q.before,'Library changed during preview');
            await api('applySource',{source:q.source,createNew:false});
            return {submitted:true,saved:false};
        }
        if(action==='save'){
            runCmd('file_save');return {submitted:true,cloudSaveConfirmed:false};
        }
        check(String(head.docType)==='1','Only schematic sheets');
        var tab=getTab(head.uuid), box=tab.parent();
        check(tab.hasClass('active') && box.is(':visible'),'Sheet not selected');
        if(action==='newSheet'){
            runCmd('new_schematic',{project:box.attr('uuid')});
            return {requested:true,saved:false};
        }
        if(action==='rename'){
            check(typeof q.title==='string' && /^[^<>\x00-\x1f]{2,128}$/.test(q.title) && q.title.trim()===q.title,'Invalid sheet title');
            check(!box.find('.tabbar-tab').filter(function(){return tabLabel($(this))===q.title;}).length,'Duplicate title');
            runCmd('rename_schdoc',{uuid:head.uuid});
            var input=tab.find('.tabbar-label input');
            check(input.length===1,'Rename field not found');
            input.val(q.title).trigger('blur');
            check(tabLabel(tab)===q.title,'Rename not confirmed');
        }else if(action==='earlier'||action==='later'){
            var index=tab.index(), delta=action==='earlier'?-1:1;
            check((delta<0?tab.prev():tab.next()).hasClass('tabbar-tab'),'Already at sheet boundary');
            runCmd(delta<0?'schdoc_moveForward':'schdoc_moveBackward',{target:tab[0]});
            check(tab.index()===index+delta,'Unexpected order');
        }else throw Error('Unsupported bridge action');
        return {title:tabLabel(tab),index:tab.index(),saved:false};
    }
    function task(socket, msg) {
        var cmd = paired ? msg.method : msg.cmd;
        var opts = paired ? msg.params : msg.options;
        var id = paired ? msg.id : msg.requestId;
        if (paired ? typeof id !== 'number' : typeof id !== 'string') return;
        function reply(ok, data) {
            if (socket !== ws || socket.readyState !== 1) return;
            var response = paired ? {id:id} : {type:'bridge/result', requestId:id};
            response.ok = ok;
            if (ok) response.result = data;
            else response.error = String(data && data.message || data);
            socket.send(JSON.stringify(response));
        }
        try {
            if (paired && cmd === '__ping') return reply(true,'pong');
            if (paired && cmd === 'getActiveProjectSchCompressStr') return reply(true,JSON.stringify(projectData()));
            if (paired && cmd === 'doCommand' && opts && !Object.keys(opts).length)
                return reply(true,{accepted:true,executed:false,scope:'named operations only'});
            if (paired && cmd === 'stdAction') {
                check(!activeJob,'Another editor task is running');
                activeJob=true;
                standardAction(opts).then(function(value){activeJob=false;reply(true,value);},
                    function(e){activeJob=false;reply(false,e);});
                return;
            }
            if (allowed.indexOf(cmd) < 0 || (paired && cmd !== 'getSource' && cmd !== 'applySource'))
                throw Error('Unsupported command');
            if (cmd === 'applySource') {
                var next = documentOf(opts.source);
                var live = documentOf(api('getSource',{type:'json'}));
                if (opts.createNew || !next || !next.head || !live || !live.head || !live.head.uuid ||
                    next.head.uuid !== live.head.uuid || String(next.head.docType) !== String(live.head.docType) ||
                    (paired && String(live.head.docType) !== '1')) throw Error('Wrong target or unsafe createNew');
            }
            var value = api(cmd, opts);
            function success(v) {
                if (cmd === 'getSource' && opts.type === 'json') v = documentOf(v);
                reply(true,cmd === 'applySource' ? 'submitted' : v);
            }
            if (value && typeof value.then === 'function') value.then(success,function(e){reply(false,e);});
            else success(value);
        } catch (e) { reply(false,e); }
    }

    function retry() {
        status = 'retrying';
        clearTimeout(timer);
        timer = setTimeout(connect,delay);
        delay = Math.min(delay * 2,15000);
    }
    function connect() {
        clearTimeout(timer);
        if (ws && ws.readyState < 2) return;
        clearInterval(heartbeat);
        var socket;
        status = 'connecting';
        try { socket = ws = new WebSocket(url); }
        catch (e) { retry(); return; }
        socket.onopen = function () {
            if (socket !== ws) return;
            connection++;
            socket.send(JSON.stringify(paired ? {hello:'easyeda-std-bridge/0.1'} :
                {type:'bridge/hello',clientId:clientId,version:version,docType:'unknown'}));
            status = paired ? 'connected' : 'waiting for welcome';
            delay = 1000;
            if (!paired) heartbeat = setInterval(function () {
                if (socket === ws && socket.readyState === 1)
                    socket.send(JSON.stringify({type:'bridge/heartbeat',clientId:clientId,sentAt:Date.now()}));
            },15000);
        };
        socket.onmessage = function (event) {
            if (ws !== socket) return;
            var msg;
            try { msg = JSON.parse(event.data); } catch (e) { return; }
            if (!msg) return;
            if (!paired && msg.type === 'bridge/welcome') status = 'connected';
            if (paired || msg.type === 'bridge/task') task(socket,msg);
        };
        socket.onclose = function (event) {
            if (socket !== ws) return;
            clearInterval(heartbeat);
            ws = null;
            if (event.code === 1008 || event.code === 4000) status = 'connection rejected';
            else retry();
        };
    }
    try {
        api('createCommand',{
            'extension-mcpbridge-status':function(){ alert('MCP Bridge '+version+' / ' + (paired?'paired':'standalone') + ' / ' + status); },
            'extension-mcpbridge-reconnect':function(){ delay = 1000; connect(); }
        });
        api('createExtensionMenu',[{text:'MCP Bridge',fordoctype:'all',submenu:[
            {text:'Status / 连接状态',cmd:'extension-mcpbridge-status'},
            {text:'Reconnect / 重新连接',cmd:'extension-mcpbridge-reconnect'}
        ]}]);
    } catch (e) { console.warn('MCP menu unavailable'); }
    connect();
})();
