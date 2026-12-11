(function (global) {
  "use strict";

  class PinkoriMultiplayer extends EventTarget {
    constructor(options) {
      super();
      const config = options || {};
      this.roomId = String(config.roomId || "");
      this.name = String(config.name || "PINKORI Player").slice(0, 30);
      this.endpoint = config.endpoint || "wss://pinkori-game.vercel.app/api/game-server";
      this.socket = null;
      this.playerId = null;
      this.players = [];
      this.connected = false;
      this.closedByUser = false;
      this.retryDelay = 1000;
      this.retryTimer = null;
      this.pingTimer = null;
      this.reconnectTimer = null;
    }

    connect() {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(this.roomId)) {
        this.dispatchEvent(new CustomEvent("error", { detail: { message: "Invalid roomId." } }));
        return;
      }
      this.closedByUser = false;
      this.openSocket();
    }

    openSocket() {
      if (this.closedByUser || (this.socket && (
        this.socket.readyState === WebSocket.OPEN ||
        this.socket.readyState === WebSocket.CONNECTING
      ))) return;

      const url = new URL(this.endpoint);
      url.searchParams.set("roomId", this.roomId);
      url.searchParams.set("name", this.name);
      url.protocol = url.protocol === "https:" ? "wss:" : url.protocol === "http:" ? "ws:" : url.protocol;

      const socket = new WebSocket(url.toString());
      this.socket = socket;

      socket.addEventListener("open", () => {
        this.retryDelay = 1000;
        this.connected = true;
        this.dispatchEvent(new Event("connect"));
        this.pingTimer = global.setInterval(() => {
          this.send({ type: "player:ping" });
        }, 8000);
      });

      socket.addEventListener("message", event => {
        let message;
        try { message = JSON.parse(event.data); } catch (_) { return; }

        if (message.type === "server:ready") {
          this.playerId = message.playerId;
          this.dispatchEvent(new CustomEvent("ready", { detail: message }));
          global.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = global.setTimeout(() => {
            if (this.socket === socket && socket.readyState === WebSocket.OPEN) {
              socket.close(4000, "Scheduled reconnect");
            }
          }, Math.max(60000, (Number(message.reconnectAfterSeconds) || 240) * 1000));
        } else if (message.type === "room:snapshot") {
          this.players = Array.isArray(message.players) ? message.players : [];
          message.playerCount = this.players.length;
          message.maxPlayers = Number(message.maxPlayers) || 50;
          this.dispatchEvent(new CustomEvent("snapshot", { detail: message }));
        } else if (message.type === "server:error") {
          this.dispatchEvent(new CustomEvent("servererror", { detail: message }));
        } else if (message.type === "server:pong") {
          this.dispatchEvent(new CustomEvent("pong", { detail: message }));
        }
      });

      socket.addEventListener("error", () => {
        this.dispatchEvent(new CustomEvent("error", { detail: { message: "WebSocket connection error." } }));
      });

      socket.addEventListener("close", () => {
        this.connected = false;
        this.playerId = null;
        global.clearInterval(this.pingTimer);
        global.clearTimeout(this.reconnectTimer);
        this.dispatchEvent(new Event("disconnect"));
        if (!this.closedByUser) {
          const delay = this.retryDelay + Math.floor(Math.random() * 500);
          this.retryTimer = global.setTimeout(() => this.openSocket(), delay);
          this.retryDelay = Math.min(this.retryDelay * 2, 10000);
        }
      });
    }

    send(payload) {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
      this.socket.send(JSON.stringify(payload));
      return true;
    }

    updateState(state) {
      return this.send({ type: "player:update", state: state || {} });
    }

    disconnect() {
      this.closedByUser = true;
      global.clearTimeout(this.retryTimer);
      global.clearTimeout(this.reconnectTimer);
      global.clearInterval(this.pingTimer);
      if (this.socket) this.socket.close(1000, "Player left");
      this.connected = false;
    }
  }

  global.PinkoriMultiplayer = PinkoriMultiplayer;
})(window);
