// LCEDA Standard: Advanced > Extensions > Run Script. Use generated local/connect.js.
(function () {
  if (typeof api !== 'function') throw Error('Run inside the Standard editor');
  var url = 'ws://127.0.0.1:3579/editor/__PAIR__';
  var protocol = 'easyeda-std-bridge/0.1';
  var extension = '__EXTENSION_ID__';
  var attempts = 0, activeSocket, retryTimer;
  function retry() {
    if (++attempts <= 30) retryTimer = setTimeout(connect, 3000);
  }
  function reconnect() {
    if (retryTimer != null) clearTimeout(retryTimer);
    attempts = 0;
    connect();
  }
  function connect() {
    retryTimer = null;
    if (activeSocket && activeSocket.readyState < 2) return;
    var ws;
    try { ws = activeSocket = new WebSocket(url); }
    catch (error) { retry(); return; }
    ws.onopen = function () { attempts=0; ws.send(JSON.stringify({hello:protocol})); };
    ws.onclose = function (e) {
      if (activeSocket !== ws) return;
      activeSocket = null;
      if (e.code !== 1008) retry();
    };
    ws.onmessage = function (event) {
      var msg = JSON.parse(event.data), p = msg.params || {}, result;
      try {
        if (msg.method === '__ping') result = 'pong';
        else if (msg.method === 'getSource' && (p.type==='compress'||p.type==='json')) {
          result = api('getSource', {type:p.type});
        } else if (msg.method === 'applySource') {
          var next = typeof p.source === 'string' ? JSON.parse(p.source) : p.source;
          var active = api('getSource', {type:'json'});
          if (!next || !next.head || !active || !active.head || !active.head.uuid ||
              active.head.uuid !== next.head.uuid || String(active.head.docType)!=='1' ||
              String(next.head.docType)!=='1') throw Error('Active sheet changed or is not a schematic');
          api('applySource',{source:p.source,createNew:false});
          result = 'submitted';
        } else throw Error('Unsupported editor operation');
        ws.send(JSON.stringify({id:msg.id,ok:true,result:result}));
      } catch (e) {ws.send(JSON.stringify({id:msg.id,ok:false,error:String(e)}));}
    };
  }
  if (extension.charAt(0) !== '_') {
    var command = 'extension-' + extension + '-reconnect';
    var commands = {};
    commands[command] = reconnect;
    try {
      api('createCommand', commands);
      api('createExtensionMenu', [{
        text: 'LCEDA MCP', fordoctype: 'all',
        submenu: [{text: 'Reconnect', cmd: command}]
      }]);
    } catch (error) {
      console.warn('LCEDA MCP menu unavailable');
    }
  }
  connect();
})();
