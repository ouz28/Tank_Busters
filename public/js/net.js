(function (global) {
  'use strict';

  class Net {
    constructor() {
      this.ws = null;
      this.handlers = new Map();
      this.connected = false;
      this.token = sessionStorage.getItem('tank.token') || null;
      this.name = sessionStorage.getItem('tank.name') || '';
      this.manualClose = false;
      this.retry = 0;
    }

    on(type, fn) {
      if (!this.handlers.has(type)) this.handlers.set(type, []);
      this.handlers.get(type).push(fn);
      return this;
    }

    emit(type, data) {
      const list = this.handlers.get(type);
      if (list) for (const fn of list) fn(data);
    }

    connect() {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = proto + '//' + location.host;
      let ws;
      try { ws = new WebSocket(url); } catch (e) { setTimeout(() => this.connect(), 2000); return; }
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        this.retry = 0;
        this.emit('open');
        this.send({ t: 'hello', name: this.name, token: this.token });
      };

      ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch (err) { return; }
        if (!msg || !msg.t) return;
        if (msg.t === 'hello' && msg.token) {
          this.token = msg.token;
          sessionStorage.setItem('tank.token', msg.token);
        }
        this.emit(msg.t, msg);
      };

      ws.onclose = () => {
        this.connected = false;
        this.emit('close');
        if (!this.manualClose) {
          this.retry = Math.min(this.retry + 1, 8);
          setTimeout(() => this.connect(), 600 * this.retry);
        }
      };

      ws.onerror = () => {};
    }

    send(obj) {
      if (this.ws && this.ws.readyState === 1) {
        this.ws.send(JSON.stringify(obj));
        return true;
      }
      return false;
    }

    setName(name) {
      this.name = name;
      sessionStorage.setItem('tank.name', name);
    }
  }

  global.Net = Net;
})(window);
