// extension-mcpbridge-id
// EasyEDA Standard. The packer substitutes the pairing placeholder for a local build.
(function () {
    'use strict';
    var key = '__PAIR__';
    var paired = /^[a-f0-9]{64}$/.test(key);
    var url = 'ws://127.0.0.1:3579/' + (paired ? 'editor/' + key : 'easyeda-std/ws');
    var clientId = 'std-' + Math.random().toString(36).slice(2);
    var ws, timer, heartbeat, delay = 1000, status = 'offline';
    var allowed = ['getSource','applySource','getSelectedIds','insertShape','moveObjs','delete','unitConvert'];

    function documentOf(source) {
        return typeof source === 'string' ? JSON.parse(source) : source;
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
            socket.send(JSON.stringify(paired ? {hello:'easyeda-std-bridge/0.1'} :
                {type:'bridge/hello',clientId:clientId,version:'0.2.0',docType:'unknown'}));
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
            'extension-mcpbridge-status':function(){ alert('MCP Bridge 0.2.0 / ' + (paired?'paired':'standalone') + ' / ' + status); },
            'extension-mcpbridge-reconnect':function(){ delay = 1000; connect(); }
        });
        api('createExtensionMenu',[{text:'MCP Bridge',fordoctype:'all',submenu:[
            {text:'Status / 连接状态',cmd:'extension-mcpbridge-status'},
            {text:'Reconnect / 重新连接',cmd:'extension-mcpbridge-reconnect'}
        ]}]);
    } catch (e) { console.warn('MCP menu unavailable'); }
    connect();
})();
