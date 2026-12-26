(() => {
  // src/store.js
  var api = window.api || {
    get: async (n, f) => {
      try {
        return JSON.parse(localStorage.getItem(n)) ?? f;
      } catch {
        return f;
      }
    },
    set: async (n, d) => {
      localStorage.setItem(n, JSON.stringify(d));
      return true;
    },
    // Version web : choix d'un fichier sur l'appareil
    openPGN: () => new Promise((resolve) => {
      const inp = document.createElement("input");
      inp.type = "file";
      inp.accept = ".pgn,application/x-chess-pgn,text/plain";
      inp.onchange = async () => {
        const f = inp.files && inp.files[0];
        resolve(f ? await f.text() : null);
      };
      inp.click();
    }),
    // Version web : partage (iPhone, Android) ou téléchargement
    savePGN: async (text, name) => {
      const file2 = new File([text], name, { type: "application/x-chess-pgn" });
      try {
        if (navigator.canShare && navigator.canShare({ files: [file2] })) {
          await navigator.share({ files: [file2], title: name });
          return true;
        }
      } catch (e) {
        if (e && e.name === "AbortError") return false;
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(file2);
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5e3);
      return true;
    }
  };
  var store = {
    settings: { name: "Moi", level: 6, tc: "10+5", color: "w", coach: true, theme: "bois", coords: true },
    games: [],
    current: null,
    training: { rating: 1200, history: [], themes: {}, done: {}, mistakes: [], endgames: {}, streak: 0 },
    async load() {
      this.settings = Object.assign(this.settings, await api.get("settings.json", {}));
      this.games = await api.get("games.json", []);
      this.current = await api.get("current.json", null);
      this.training = Object.assign(this.training, await api.get("training.json", {}));
    },
    saveSettings() {
      return api.set("settings.json", this.settings);
    },
    saveGames() {
      return api.set("games.json", this.games);
    },
    saveCurrent() {
      return api.set("current.json", this.current);
    },
    saveTraining() {
      return api.set("training.json", this.training);
    },
    game(id) {
      return this.games.find((g) => g.id === id);
    }
  };

  // src/engine.js
  var MOBILE = typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  var Engine = class {
    constructor(name = "moteur") {
      this.name = name;
      this.listeners = /* @__PURE__ */ new Set();
      this.queue = Promise.resolve();
      this.gen = 0;
      this.running = false;
      this.opts = {};
      this.w = new Worker("engine/stockfish-nnue-16-single.js");
      this.w.onmessage = (e) => {
        const line = typeof e.data === "string" ? e.data : "";
        for (const f of Array.from(this.listeners)) f(line);
      };
      this.w.onerror = (e) => console.error("Moteur", e);
      this.ready = this._init();
    }
    send(cmd) {
      this.w.postMessage(cmd);
    }
    wait(pred) {
      return new Promise((res) => {
        const f = (l) => {
          if (pred(l)) {
            this.listeners.delete(f);
            res(l);
          }
        };
        this.listeners.add(f);
      });
    }
    async _init() {
      this.send("uci");
      await this.wait((l) => l === "uciok");
      this.send(`setoption name Hash value ${MOBILE ? 16 : 64}`);
      this.send("isready");
      await this.wait((l) => l === "readyok");
    }
    async setOption(name, value) {
      if (this.opts[name] === value) return;
      this.opts[name] = value;
      this.send(`setoption name ${name} value ${value}`);
    }
    // Annule tout ce qui est en attente et arrête la recherche en cours
    cancel() {
      this.gen++;
      if (this.running) this.send("stop");
    }
    /**
     * Lance une recherche. fen : position ; limit : { depth } | { movetime } | { infinite: true }
     * onInfo(lines) est appelé à chaque info (lines[i] = { multipv, depth, score:{cp|mate} (côté au trait), pv:[uci] })
     * Renvoie { bestmove, lines } ou null si annulée avant de démarrer.
     */
    search({ fen, limit = { depth: 12 }, multipv = 1, options = {}, onInfo }) {
      const myGen = this.gen;
      const job = async () => {
        await this.ready;
        if (myGen !== this.gen) return null;
        for (const [k, v] of Object.entries(options)) await this.setOption(k, v);
        await this.setOption("MultiPV", multipv);
        this.send("isready");
        await this.wait((l) => l === "readyok");
        if (myGen !== this.gen) return null;
        this.send(`position fen ${fen}`);
        const lines = [];
        const f = (l) => {
          if (!l.startsWith("info") || !l.includes(" pv ")) return;
          const p2 = parseInfo(l);
          if (!p2) return;
          lines[p2.multipv - 1] = p2;
          if (onInfo) onInfo(lines.filter(Boolean).slice(), p2);
        };
        this.listeners.add(f);
        const go2 = limit.infinite ? "go infinite" : limit.movetime ? `go movetime ${Math.round(limit.movetime)}` : `go depth ${limit.depth}`;
        this.running = true;
        this.send(go2);
        const bm = await this.wait((l) => l.startsWith("bestmove"));
        this.running = false;
        this.listeners.delete(f);
        const best = bm.split(" ")[1];
        return { bestmove: best && best !== "(none)" ? best : null, lines: lines.filter(Boolean), cancelled: myGen !== this.gen };
      };
      const p = this.queue.then(job, job);
      this.queue = p.catch(() => {
      });
      return p;
    }
  };
  function parseInfo(l) {
    const t = l.split(" ");
    const o = { multipv: 1, depth: 0, score: null, pv: [] };
    for (let i = 1; i < t.length; i++) {
      const k = t[i];
      if (k === "depth") o.depth = +t[++i];
      else if (k === "multipv") o.multipv = +t[++i];
      else if (k === "score") {
        const kind = t[++i];
        const v = +t[++i];
        o.score = kind === "mate" ? { mate: v } : { cp: v };
        if (t[i + 1] === "lowerbound" || t[i + 1] === "upperbound") {
          o.bound = true;
          i++;
        }
      } else if (k === "nodes") o.nodes = +t[++i];
      else if (k === "pv") {
        o.pv = t.slice(i + 1);
        break;
      }
    }
    if (!o.score || o.bound) return null;
    return o;
  }
  function whiteScore(score, fen) {
    if (!score) return null;
    const black = fen.split(" ")[1] === "b";
    if (!black) return score;
    return score.mate !== void 0 ? { mate: -score.mate } : { cp: -score.cp };
  }
  var LEVELS = [
    { n: 1, label: "D\xE9butant", opts: { UCI_LimitStrength: false, "Skill Level": 0 }, depth: 1 },
    { n: 2, label: "Novice", opts: { UCI_LimitStrength: false, "Skill Level": 1 }, depth: 2 },
    { n: 3, label: "Apprenti", opts: { UCI_LimitStrength: false, "Skill Level": 3 }, depth: 3 },
    { n: 4, label: "Joueur de club d\xE9butant", opts: { UCI_LimitStrength: false, "Skill Level": 5 }, depth: 5 },
    { n: 5, label: "\u2248 1 350 Elo", opts: { "Skill Level": 20, UCI_LimitStrength: true, UCI_Elo: 1350 } },
    { n: 6, label: "\u2248 1 500 Elo", opts: { "Skill Level": 20, UCI_LimitStrength: true, UCI_Elo: 1500 } },
    { n: 7, label: "\u2248 1 650 Elo", opts: { "Skill Level": 20, UCI_LimitStrength: true, UCI_Elo: 1650 } },
    { n: 8, label: "\u2248 1 800 Elo", opts: { "Skill Level": 20, UCI_LimitStrength: true, UCI_Elo: 1800 } },
    { n: 9, label: "\u2248 2 000 Elo", opts: { "Skill Level": 20, UCI_LimitStrength: true, UCI_Elo: 2e3 } },
    { n: 10, label: "\u2248 2 200 Elo", opts: { "Skill Level": 20, UCI_LimitStrength: true, UCI_Elo: 2200 } },
    { n: 11, label: "\u2248 2 500 Elo", opts: { "Skill Level": 20, UCI_LimitStrength: true, UCI_Elo: 2500 } },
    { n: 12, label: "Stockfish sans limite", opts: { "Skill Level": 20, UCI_LimitStrength: false } }
  ];

  // node_modules/chess.js/dist/esm/chess.js
  function rootNode(comment) {
    return comment !== null ? { comment, variations: [] } : { variations: [] };
  }
  function node(move3, suffix, nag, comment, variations) {
    const node2 = { move: move3, variations };
    if (suffix) {
      node2.suffix = suffix;
    }
    if (nag) {
      node2.nag = nag;
    }
    if (comment !== null) {
      node2.comment = comment;
    }
    return node2;
  }
  function lineToTree(...nodes) {
    const [root, ...rest] = nodes;
    let parent = root;
    for (const child of rest) {
      if (child !== null) {
        parent.variations = [child, ...child.variations];
        child.variations = [];
        parent = child;
      }
    }
    return root;
  }
  function pgn(headers, game) {
    if (game.marker && game.marker.comment) {
      let node2 = game.root;
      while (true) {
        const next = node2.variations[0];
        if (!next) {
          node2.comment = game.marker.comment;
          break;
        }
        node2 = next;
      }
    }
    return {
      headers,
      root: game.root,
      result: (game.marker && game.marker.result) ?? void 0
    };
  }
  function peg$subclass(child, parent) {
    function C() {
      this.constructor = child;
    }
    C.prototype = parent.prototype;
    child.prototype = new C();
  }
  function peg$SyntaxError(message, expected, found, location2) {
    var self = Error.call(this, message);
    if (Object.setPrototypeOf) {
      Object.setPrototypeOf(self, peg$SyntaxError.prototype);
    }
    self.expected = expected;
    self.found = found;
    self.location = location2;
    self.name = "SyntaxError";
    return self;
  }
  peg$subclass(peg$SyntaxError, Error);
  function peg$padEnd(str, targetLength, padString) {
    padString = padString || " ";
    if (str.length > targetLength) {
      return str;
    }
    targetLength -= str.length;
    padString += padString.repeat(targetLength);
    return str + padString.slice(0, targetLength);
  }
  peg$SyntaxError.prototype.format = function(sources) {
    var str = "Error: " + this.message;
    if (this.location) {
      var src = null;
      var k;
      for (k = 0; k < sources.length; k++) {
        if (sources[k].source === this.location.source) {
          src = sources[k].text.split(/\r\n|\n|\r/g);
          break;
        }
      }
      var s = this.location.start;
      var offset_s = this.location.source && typeof this.location.source.offset === "function" ? this.location.source.offset(s) : s;
      var loc = this.location.source + ":" + offset_s.line + ":" + offset_s.column;
      if (src) {
        var e = this.location.end;
        var filler = peg$padEnd("", offset_s.line.toString().length, " ");
        var line = src[s.line - 1];
        var last = s.line === e.line ? e.column : line.length + 1;
        var hatLen = last - s.column || 1;
        str += "\n --> " + loc + "\n" + filler + " |\n" + offset_s.line + " | " + line + "\n" + filler + " | " + peg$padEnd("", s.column - 1, " ") + peg$padEnd("", hatLen, "^");
      } else {
        str += "\n at " + loc;
      }
    }
    return str;
  };
  peg$SyntaxError.buildMessage = function(expected, found) {
    var DESCRIBE_EXPECTATION_FNS = {
      literal: function(expectation) {
        return '"' + literalEscape(expectation.text) + '"';
      },
      class: function(expectation) {
        var escapedParts = expectation.parts.map(function(part) {
          return Array.isArray(part) ? classEscape(part[0]) + "-" + classEscape(part[1]) : classEscape(part);
        });
        return "[" + (expectation.inverted ? "^" : "") + escapedParts.join("") + "]";
      },
      any: function() {
        return "any character";
      },
      end: function() {
        return "end of input";
      },
      other: function(expectation) {
        return expectation.description;
      }
    };
    function hex(ch) {
      return ch.charCodeAt(0).toString(16).toUpperCase();
    }
    function literalEscape(s) {
      return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\0/g, "\\0").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/[\x00-\x0F]/g, function(ch) {
        return "\\x0" + hex(ch);
      }).replace(/[\x10-\x1F\x7F-\x9F]/g, function(ch) {
        return "\\x" + hex(ch);
      });
    }
    function classEscape(s) {
      return s.replace(/\\/g, "\\\\").replace(/\]/g, "\\]").replace(/\^/g, "\\^").replace(/-/g, "\\-").replace(/\0/g, "\\0").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/[\x00-\x0F]/g, function(ch) {
        return "\\x0" + hex(ch);
      }).replace(/[\x10-\x1F\x7F-\x9F]/g, function(ch) {
        return "\\x" + hex(ch);
      });
    }
    function describeExpectation(expectation) {
      return DESCRIBE_EXPECTATION_FNS[expectation.type](expectation);
    }
    function describeExpected(expected2) {
      var descriptions = expected2.map(describeExpectation);
      var i, j;
      descriptions.sort();
      if (descriptions.length > 0) {
        for (i = 1, j = 1; i < descriptions.length; i++) {
          if (descriptions[i - 1] !== descriptions[i]) {
            descriptions[j] = descriptions[i];
            j++;
          }
        }
        descriptions.length = j;
      }
      switch (descriptions.length) {
        case 1:
          return descriptions[0];
        case 2:
          return descriptions[0] + " or " + descriptions[1];
        default:
          return descriptions.slice(0, -1).join(", ") + ", or " + descriptions[descriptions.length - 1];
      }
    }
    function describeFound(found2) {
      return found2 ? '"' + literalEscape(found2) + '"' : "end of input";
    }
    return "Expected " + describeExpected(expected) + " but " + describeFound(found) + " found.";
  };
  function peg$parse(input, options) {
    options = options !== void 0 ? options : {};
    var peg$FAILED = {};
    var peg$source = options.grammarSource;
    var peg$startRuleFunctions = { pgn: peg$parsepgn };
    var peg$startRuleFunction = peg$parsepgn;
    var peg$c0 = "[";
    var peg$c1 = '"';
    var peg$c2 = "]";
    var peg$c3 = ".";
    var peg$c4 = "O-O-O";
    var peg$c5 = "O-O";
    var peg$c6 = "0-0-0";
    var peg$c7 = "0-0";
    var peg$c8 = "$";
    var peg$c9 = "{";
    var peg$c10 = "}";
    var peg$c11 = ";";
    var peg$c12 = "(";
    var peg$c13 = ")";
    var peg$c14 = "1-0";
    var peg$c15 = "0-1";
    var peg$c16 = "1/2-1/2";
    var peg$c17 = "*";
    var peg$r0 = /^[a-zA-Z]/;
    var peg$r1 = /^[^"]/;
    var peg$r2 = /^[0-9]/;
    var peg$r3 = /^[.]/;
    var peg$r4 = /^[a-zA-Z1-8\-=]/;
    var peg$r5 = /^[+#]/;
    var peg$r6 = /^[!?]/;
    var peg$r7 = /^[^}]/;
    var peg$r8 = /^[^\r\n]/;
    var peg$r9 = /^[ \t\r\n]/;
    var peg$e0 = peg$otherExpectation("tag pair");
    var peg$e1 = peg$literalExpectation("[", false);
    var peg$e2 = peg$literalExpectation('"', false);
    var peg$e3 = peg$literalExpectation("]", false);
    var peg$e4 = peg$otherExpectation("tag name");
    var peg$e5 = peg$classExpectation([["a", "z"], ["A", "Z"]], false, false);
    var peg$e6 = peg$otherExpectation("tag value");
    var peg$e7 = peg$classExpectation(['"'], true, false);
    var peg$e8 = peg$otherExpectation("move number");
    var peg$e9 = peg$classExpectation([["0", "9"]], false, false);
    var peg$e10 = peg$literalExpectation(".", false);
    var peg$e11 = peg$classExpectation(["."], false, false);
    var peg$e12 = peg$otherExpectation("standard algebraic notation");
    var peg$e13 = peg$literalExpectation("O-O-O", false);
    var peg$e14 = peg$literalExpectation("O-O", false);
    var peg$e15 = peg$literalExpectation("0-0-0", false);
    var peg$e16 = peg$literalExpectation("0-0", false);
    var peg$e17 = peg$classExpectation([["a", "z"], ["A", "Z"], ["1", "8"], "-", "="], false, false);
    var peg$e18 = peg$classExpectation(["+", "#"], false, false);
    var peg$e19 = peg$otherExpectation("suffix annotation");
    var peg$e20 = peg$classExpectation(["!", "?"], false, false);
    var peg$e21 = peg$otherExpectation("NAG");
    var peg$e22 = peg$literalExpectation("$", false);
    var peg$e23 = peg$otherExpectation("brace comment");
    var peg$e24 = peg$literalExpectation("{", false);
    var peg$e25 = peg$classExpectation(["}"], true, false);
    var peg$e26 = peg$literalExpectation("}", false);
    var peg$e27 = peg$otherExpectation("rest of line comment");
    var peg$e28 = peg$literalExpectation(";", false);
    var peg$e29 = peg$classExpectation(["\r", "\n"], true, false);
    var peg$e30 = peg$otherExpectation("variation");
    var peg$e31 = peg$literalExpectation("(", false);
    var peg$e32 = peg$literalExpectation(")", false);
    var peg$e33 = peg$otherExpectation("game termination marker");
    var peg$e34 = peg$literalExpectation("1-0", false);
    var peg$e35 = peg$literalExpectation("0-1", false);
    var peg$e36 = peg$literalExpectation("1/2-1/2", false);
    var peg$e37 = peg$literalExpectation("*", false);
    var peg$e38 = peg$otherExpectation("whitespace");
    var peg$e39 = peg$classExpectation([" ", "	", "\r", "\n"], false, false);
    var peg$f0 = function(headers, game) {
      return pgn(headers, game);
    };
    var peg$f1 = function(tagPairs) {
      return Object.fromEntries(tagPairs);
    };
    var peg$f2 = function(tagName, tagValue) {
      return [tagName, tagValue];
    };
    var peg$f3 = function(root, marker) {
      return { root, marker };
    };
    var peg$f4 = function(comment, moves) {
      return lineToTree(rootNode(comment), ...moves.flat());
    };
    var peg$f5 = function(san, suffix, nag, comment, variations) {
      return node(san, suffix, nag, comment, variations);
    };
    var peg$f6 = function(nag) {
      return nag;
    };
    var peg$f7 = function(comment) {
      return comment.replace(/[\r\n]+/g, " ");
    };
    var peg$f8 = function(comment) {
      return comment.trim();
    };
    var peg$f9 = function(line) {
      return line;
    };
    var peg$f10 = function(result, comment) {
      return { result, comment };
    };
    var peg$currPos = options.peg$currPos | 0;
    var peg$posDetailsCache = [{ line: 1, column: 1 }];
    var peg$maxFailPos = peg$currPos;
    var peg$maxFailExpected = options.peg$maxFailExpected || [];
    var peg$silentFails = options.peg$silentFails | 0;
    var peg$result;
    if (options.startRule) {
      if (!(options.startRule in peg$startRuleFunctions)) {
        throw new Error(`Can't start parsing from rule "` + options.startRule + '".');
      }
      peg$startRuleFunction = peg$startRuleFunctions[options.startRule];
    }
    function peg$literalExpectation(text, ignoreCase) {
      return { type: "literal", text, ignoreCase };
    }
    function peg$classExpectation(parts, inverted, ignoreCase) {
      return { type: "class", parts, inverted, ignoreCase };
    }
    function peg$endExpectation() {
      return { type: "end" };
    }
    function peg$otherExpectation(description) {
      return { type: "other", description };
    }
    function peg$computePosDetails(pos) {
      var details = peg$posDetailsCache[pos];
      var p;
      if (details) {
        return details;
      } else {
        if (pos >= peg$posDetailsCache.length) {
          p = peg$posDetailsCache.length - 1;
        } else {
          p = pos;
          while (!peg$posDetailsCache[--p]) {
          }
        }
        details = peg$posDetailsCache[p];
        details = {
          line: details.line,
          column: details.column
        };
        while (p < pos) {
          if (input.charCodeAt(p) === 10) {
            details.line++;
            details.column = 1;
          } else {
            details.column++;
          }
          p++;
        }
        peg$posDetailsCache[pos] = details;
        return details;
      }
    }
    function peg$computeLocation(startPos, endPos, offset) {
      var startPosDetails = peg$computePosDetails(startPos);
      var endPosDetails = peg$computePosDetails(endPos);
      var res = {
        source: peg$source,
        start: {
          offset: startPos,
          line: startPosDetails.line,
          column: startPosDetails.column
        },
        end: {
          offset: endPos,
          line: endPosDetails.line,
          column: endPosDetails.column
        }
      };
      return res;
    }
    function peg$fail(expected) {
      if (peg$currPos < peg$maxFailPos) {
        return;
      }
      if (peg$currPos > peg$maxFailPos) {
        peg$maxFailPos = peg$currPos;
        peg$maxFailExpected = [];
      }
      peg$maxFailExpected.push(expected);
    }
    function peg$buildStructuredError(expected, found, location2) {
      return new peg$SyntaxError(
        peg$SyntaxError.buildMessage(expected, found),
        expected,
        found,
        location2
      );
    }
    function peg$parsepgn() {
      var s0, s1, s2;
      s0 = peg$currPos;
      s1 = peg$parsetagPairSection();
      s2 = peg$parsemoveTextSection();
      s0 = peg$f0(s1, s2);
      return s0;
    }
    function peg$parsetagPairSection() {
      var s0, s1, s2;
      s0 = peg$currPos;
      s1 = [];
      s2 = peg$parsetagPair();
      while (s2 !== peg$FAILED) {
        s1.push(s2);
        s2 = peg$parsetagPair();
      }
      s2 = peg$parse_();
      s0 = peg$f1(s1);
      return s0;
    }
    function peg$parsetagPair() {
      var s0, s2, s4, s6, s7, s8, s10;
      peg$silentFails++;
      s0 = peg$currPos;
      peg$parse_();
      if (input.charCodeAt(peg$currPos) === 91) {
        s2 = peg$c0;
        peg$currPos++;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e1);
        }
      }
      if (s2 !== peg$FAILED) {
        peg$parse_();
        s4 = peg$parsetagName();
        if (s4 !== peg$FAILED) {
          peg$parse_();
          if (input.charCodeAt(peg$currPos) === 34) {
            s6 = peg$c1;
            peg$currPos++;
          } else {
            s6 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e2);
            }
          }
          if (s6 !== peg$FAILED) {
            s7 = peg$parsetagValue();
            if (input.charCodeAt(peg$currPos) === 34) {
              s8 = peg$c1;
              peg$currPos++;
            } else {
              s8 = peg$FAILED;
              if (peg$silentFails === 0) {
                peg$fail(peg$e2);
              }
            }
            if (s8 !== peg$FAILED) {
              peg$parse_();
              if (input.charCodeAt(peg$currPos) === 93) {
                s10 = peg$c2;
                peg$currPos++;
              } else {
                s10 = peg$FAILED;
                if (peg$silentFails === 0) {
                  peg$fail(peg$e3);
                }
              }
              if (s10 !== peg$FAILED) {
                s0 = peg$f2(s4, s7);
              } else {
                peg$currPos = s0;
                s0 = peg$FAILED;
              }
            } else {
              peg$currPos = s0;
              s0 = peg$FAILED;
            }
          } else {
            peg$currPos = s0;
            s0 = peg$FAILED;
          }
        } else {
          peg$currPos = s0;
          s0 = peg$FAILED;
        }
      } else {
        peg$currPos = s0;
        s0 = peg$FAILED;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        if (peg$silentFails === 0) {
          peg$fail(peg$e0);
        }
      }
      return s0;
    }
    function peg$parsetagName() {
      var s0, s1, s2;
      peg$silentFails++;
      s0 = peg$currPos;
      s1 = [];
      s2 = input.charAt(peg$currPos);
      if (peg$r0.test(s2)) {
        peg$currPos++;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e5);
        }
      }
      if (s2 !== peg$FAILED) {
        while (s2 !== peg$FAILED) {
          s1.push(s2);
          s2 = input.charAt(peg$currPos);
          if (peg$r0.test(s2)) {
            peg$currPos++;
          } else {
            s2 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e5);
            }
          }
        }
      } else {
        s1 = peg$FAILED;
      }
      if (s1 !== peg$FAILED) {
        s0 = input.substring(s0, peg$currPos);
      } else {
        s0 = s1;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e4);
        }
      }
      return s0;
    }
    function peg$parsetagValue() {
      var s0, s1, s2;
      peg$silentFails++;
      s0 = peg$currPos;
      s1 = [];
      s2 = input.charAt(peg$currPos);
      if (peg$r1.test(s2)) {
        peg$currPos++;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e7);
        }
      }
      while (s2 !== peg$FAILED) {
        s1.push(s2);
        s2 = input.charAt(peg$currPos);
        if (peg$r1.test(s2)) {
          peg$currPos++;
        } else {
          s2 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e7);
          }
        }
      }
      s0 = input.substring(s0, peg$currPos);
      peg$silentFails--;
      s1 = peg$FAILED;
      if (peg$silentFails === 0) {
        peg$fail(peg$e6);
      }
      return s0;
    }
    function peg$parsemoveTextSection() {
      var s0, s1, s3;
      s0 = peg$currPos;
      s1 = peg$parseline();
      peg$parse_();
      s3 = peg$parsegameTerminationMarker();
      if (s3 === peg$FAILED) {
        s3 = null;
      }
      peg$parse_();
      s0 = peg$f3(s1, s3);
      return s0;
    }
    function peg$parseline() {
      var s0, s1, s2, s3;
      s0 = peg$currPos;
      s1 = peg$parsecomment();
      if (s1 === peg$FAILED) {
        s1 = null;
      }
      s2 = [];
      s3 = peg$parsemove();
      while (s3 !== peg$FAILED) {
        s2.push(s3);
        s3 = peg$parsemove();
      }
      s0 = peg$f4(s1, s2);
      return s0;
    }
    function peg$parsemove() {
      var s0, s4, s5, s6, s7, s8, s9, s10;
      s0 = peg$currPos;
      peg$parse_();
      peg$parsemoveNumber();
      peg$parse_();
      s4 = peg$parsesan();
      if (s4 !== peg$FAILED) {
        s5 = peg$parsesuffixAnnotation();
        if (s5 === peg$FAILED) {
          s5 = null;
        }
        s6 = [];
        s7 = peg$parsenag();
        while (s7 !== peg$FAILED) {
          s6.push(s7);
          s7 = peg$parsenag();
        }
        s7 = peg$parse_();
        s8 = peg$parsecomment();
        if (s8 === peg$FAILED) {
          s8 = null;
        }
        s9 = [];
        s10 = peg$parsevariation();
        while (s10 !== peg$FAILED) {
          s9.push(s10);
          s10 = peg$parsevariation();
        }
        s0 = peg$f5(s4, s5, s6, s8, s9);
      } else {
        peg$currPos = s0;
        s0 = peg$FAILED;
      }
      return s0;
    }
    function peg$parsemoveNumber() {
      var s0, s1, s2, s3, s4, s5;
      peg$silentFails++;
      s0 = peg$currPos;
      s1 = [];
      s2 = input.charAt(peg$currPos);
      if (peg$r2.test(s2)) {
        peg$currPos++;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e9);
        }
      }
      while (s2 !== peg$FAILED) {
        s1.push(s2);
        s2 = input.charAt(peg$currPos);
        if (peg$r2.test(s2)) {
          peg$currPos++;
        } else {
          s2 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e9);
          }
        }
      }
      if (input.charCodeAt(peg$currPos) === 46) {
        s2 = peg$c3;
        peg$currPos++;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e10);
        }
      }
      if (s2 !== peg$FAILED) {
        s3 = peg$parse_();
        s4 = [];
        s5 = input.charAt(peg$currPos);
        if (peg$r3.test(s5)) {
          peg$currPos++;
        } else {
          s5 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e11);
          }
        }
        while (s5 !== peg$FAILED) {
          s4.push(s5);
          s5 = input.charAt(peg$currPos);
          if (peg$r3.test(s5)) {
            peg$currPos++;
          } else {
            s5 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e11);
            }
          }
        }
        s1 = [s1, s2, s3, s4];
        s0 = s1;
      } else {
        peg$currPos = s0;
        s0 = peg$FAILED;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e8);
        }
      }
      return s0;
    }
    function peg$parsesan() {
      var s0, s1, s2, s3, s4, s5;
      peg$silentFails++;
      s0 = peg$currPos;
      s1 = peg$currPos;
      if (input.substr(peg$currPos, 5) === peg$c4) {
        s2 = peg$c4;
        peg$currPos += 5;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e13);
        }
      }
      if (s2 === peg$FAILED) {
        if (input.substr(peg$currPos, 3) === peg$c5) {
          s2 = peg$c5;
          peg$currPos += 3;
        } else {
          s2 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e14);
          }
        }
        if (s2 === peg$FAILED) {
          if (input.substr(peg$currPos, 5) === peg$c6) {
            s2 = peg$c6;
            peg$currPos += 5;
          } else {
            s2 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e15);
            }
          }
          if (s2 === peg$FAILED) {
            if (input.substr(peg$currPos, 3) === peg$c7) {
              s2 = peg$c7;
              peg$currPos += 3;
            } else {
              s2 = peg$FAILED;
              if (peg$silentFails === 0) {
                peg$fail(peg$e16);
              }
            }
            if (s2 === peg$FAILED) {
              s2 = peg$currPos;
              s3 = input.charAt(peg$currPos);
              if (peg$r0.test(s3)) {
                peg$currPos++;
              } else {
                s3 = peg$FAILED;
                if (peg$silentFails === 0) {
                  peg$fail(peg$e5);
                }
              }
              if (s3 !== peg$FAILED) {
                s4 = [];
                s5 = input.charAt(peg$currPos);
                if (peg$r4.test(s5)) {
                  peg$currPos++;
                } else {
                  s5 = peg$FAILED;
                  if (peg$silentFails === 0) {
                    peg$fail(peg$e17);
                  }
                }
                if (s5 !== peg$FAILED) {
                  while (s5 !== peg$FAILED) {
                    s4.push(s5);
                    s5 = input.charAt(peg$currPos);
                    if (peg$r4.test(s5)) {
                      peg$currPos++;
                    } else {
                      s5 = peg$FAILED;
                      if (peg$silentFails === 0) {
                        peg$fail(peg$e17);
                      }
                    }
                  }
                } else {
                  s4 = peg$FAILED;
                }
                if (s4 !== peg$FAILED) {
                  s3 = [s3, s4];
                  s2 = s3;
                } else {
                  peg$currPos = s2;
                  s2 = peg$FAILED;
                }
              } else {
                peg$currPos = s2;
                s2 = peg$FAILED;
              }
            }
          }
        }
      }
      if (s2 !== peg$FAILED) {
        s3 = input.charAt(peg$currPos);
        if (peg$r5.test(s3)) {
          peg$currPos++;
        } else {
          s3 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e18);
          }
        }
        if (s3 === peg$FAILED) {
          s3 = null;
        }
        s2 = [s2, s3];
        s1 = s2;
      } else {
        peg$currPos = s1;
        s1 = peg$FAILED;
      }
      if (s1 !== peg$FAILED) {
        s0 = input.substring(s0, peg$currPos);
      } else {
        s0 = s1;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e12);
        }
      }
      return s0;
    }
    function peg$parsesuffixAnnotation() {
      var s0, s1, s2;
      peg$silentFails++;
      s0 = peg$currPos;
      s1 = [];
      s2 = input.charAt(peg$currPos);
      if (peg$r6.test(s2)) {
        peg$currPos++;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e20);
        }
      }
      while (s2 !== peg$FAILED) {
        s1.push(s2);
        if (s1.length >= 2) {
          s2 = peg$FAILED;
        } else {
          s2 = input.charAt(peg$currPos);
          if (peg$r6.test(s2)) {
            peg$currPos++;
          } else {
            s2 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e20);
            }
          }
        }
      }
      if (s1.length < 1) {
        peg$currPos = s0;
        s0 = peg$FAILED;
      } else {
        s0 = s1;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e19);
        }
      }
      return s0;
    }
    function peg$parsenag() {
      var s0, s2, s3, s4, s5;
      peg$silentFails++;
      s0 = peg$currPos;
      peg$parse_();
      if (input.charCodeAt(peg$currPos) === 36) {
        s2 = peg$c8;
        peg$currPos++;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e22);
        }
      }
      if (s2 !== peg$FAILED) {
        s3 = peg$currPos;
        s4 = [];
        s5 = input.charAt(peg$currPos);
        if (peg$r2.test(s5)) {
          peg$currPos++;
        } else {
          s5 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e9);
          }
        }
        if (s5 !== peg$FAILED) {
          while (s5 !== peg$FAILED) {
            s4.push(s5);
            s5 = input.charAt(peg$currPos);
            if (peg$r2.test(s5)) {
              peg$currPos++;
            } else {
              s5 = peg$FAILED;
              if (peg$silentFails === 0) {
                peg$fail(peg$e9);
              }
            }
          }
        } else {
          s4 = peg$FAILED;
        }
        if (s4 !== peg$FAILED) {
          s3 = input.substring(s3, peg$currPos);
        } else {
          s3 = s4;
        }
        if (s3 !== peg$FAILED) {
          s0 = peg$f6(s3);
        } else {
          peg$currPos = s0;
          s0 = peg$FAILED;
        }
      } else {
        peg$currPos = s0;
        s0 = peg$FAILED;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        if (peg$silentFails === 0) {
          peg$fail(peg$e21);
        }
      }
      return s0;
    }
    function peg$parsecomment() {
      var s0;
      s0 = peg$parsebraceComment();
      if (s0 === peg$FAILED) {
        s0 = peg$parserestOfLineComment();
      }
      return s0;
    }
    function peg$parsebraceComment() {
      var s0, s1, s2, s3, s4;
      peg$silentFails++;
      s0 = peg$currPos;
      if (input.charCodeAt(peg$currPos) === 123) {
        s1 = peg$c9;
        peg$currPos++;
      } else {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e24);
        }
      }
      if (s1 !== peg$FAILED) {
        s2 = peg$currPos;
        s3 = [];
        s4 = input.charAt(peg$currPos);
        if (peg$r7.test(s4)) {
          peg$currPos++;
        } else {
          s4 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e25);
          }
        }
        while (s4 !== peg$FAILED) {
          s3.push(s4);
          s4 = input.charAt(peg$currPos);
          if (peg$r7.test(s4)) {
            peg$currPos++;
          } else {
            s4 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e25);
            }
          }
        }
        s2 = input.substring(s2, peg$currPos);
        if (input.charCodeAt(peg$currPos) === 125) {
          s3 = peg$c10;
          peg$currPos++;
        } else {
          s3 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e26);
          }
        }
        if (s3 !== peg$FAILED) {
          s0 = peg$f7(s2);
        } else {
          peg$currPos = s0;
          s0 = peg$FAILED;
        }
      } else {
        peg$currPos = s0;
        s0 = peg$FAILED;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e23);
        }
      }
      return s0;
    }
    function peg$parserestOfLineComment() {
      var s0, s1, s2, s3, s4;
      peg$silentFails++;
      s0 = peg$currPos;
      if (input.charCodeAt(peg$currPos) === 59) {
        s1 = peg$c11;
        peg$currPos++;
      } else {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e28);
        }
      }
      if (s1 !== peg$FAILED) {
        s2 = peg$currPos;
        s3 = [];
        s4 = input.charAt(peg$currPos);
        if (peg$r8.test(s4)) {
          peg$currPos++;
        } else {
          s4 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e29);
          }
        }
        while (s4 !== peg$FAILED) {
          s3.push(s4);
          s4 = input.charAt(peg$currPos);
          if (peg$r8.test(s4)) {
            peg$currPos++;
          } else {
            s4 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e29);
            }
          }
        }
        s2 = input.substring(s2, peg$currPos);
        s0 = peg$f8(s2);
      } else {
        peg$currPos = s0;
        s0 = peg$FAILED;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e27);
        }
      }
      return s0;
    }
    function peg$parsevariation() {
      var s0, s2, s3, s5;
      peg$silentFails++;
      s0 = peg$currPos;
      peg$parse_();
      if (input.charCodeAt(peg$currPos) === 40) {
        s2 = peg$c12;
        peg$currPos++;
      } else {
        s2 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e31);
        }
      }
      if (s2 !== peg$FAILED) {
        s3 = peg$parseline();
        if (s3 !== peg$FAILED) {
          peg$parse_();
          if (input.charCodeAt(peg$currPos) === 41) {
            s5 = peg$c13;
            peg$currPos++;
          } else {
            s5 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e32);
            }
          }
          if (s5 !== peg$FAILED) {
            s0 = peg$f9(s3);
          } else {
            peg$currPos = s0;
            s0 = peg$FAILED;
          }
        } else {
          peg$currPos = s0;
          s0 = peg$FAILED;
        }
      } else {
        peg$currPos = s0;
        s0 = peg$FAILED;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        if (peg$silentFails === 0) {
          peg$fail(peg$e30);
        }
      }
      return s0;
    }
    function peg$parsegameTerminationMarker() {
      var s0, s1, s3;
      peg$silentFails++;
      s0 = peg$currPos;
      if (input.substr(peg$currPos, 3) === peg$c14) {
        s1 = peg$c14;
        peg$currPos += 3;
      } else {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e34);
        }
      }
      if (s1 === peg$FAILED) {
        if (input.substr(peg$currPos, 3) === peg$c15) {
          s1 = peg$c15;
          peg$currPos += 3;
        } else {
          s1 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e35);
          }
        }
        if (s1 === peg$FAILED) {
          if (input.substr(peg$currPos, 7) === peg$c16) {
            s1 = peg$c16;
            peg$currPos += 7;
          } else {
            s1 = peg$FAILED;
            if (peg$silentFails === 0) {
              peg$fail(peg$e36);
            }
          }
          if (s1 === peg$FAILED) {
            if (input.charCodeAt(peg$currPos) === 42) {
              s1 = peg$c17;
              peg$currPos++;
            } else {
              s1 = peg$FAILED;
              if (peg$silentFails === 0) {
                peg$fail(peg$e37);
              }
            }
          }
        }
      }
      if (s1 !== peg$FAILED) {
        peg$parse_();
        s3 = peg$parsecomment();
        if (s3 === peg$FAILED) {
          s3 = null;
        }
        s0 = peg$f10(s1, s3);
      } else {
        peg$currPos = s0;
        s0 = peg$FAILED;
      }
      peg$silentFails--;
      if (s0 === peg$FAILED) {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e33);
        }
      }
      return s0;
    }
    function peg$parse_() {
      var s0, s1;
      peg$silentFails++;
      s0 = [];
      s1 = input.charAt(peg$currPos);
      if (peg$r9.test(s1)) {
        peg$currPos++;
      } else {
        s1 = peg$FAILED;
        if (peg$silentFails === 0) {
          peg$fail(peg$e39);
        }
      }
      while (s1 !== peg$FAILED) {
        s0.push(s1);
        s1 = input.charAt(peg$currPos);
        if (peg$r9.test(s1)) {
          peg$currPos++;
        } else {
          s1 = peg$FAILED;
          if (peg$silentFails === 0) {
            peg$fail(peg$e39);
          }
        }
      }
      peg$silentFails--;
      s1 = peg$FAILED;
      if (peg$silentFails === 0) {
        peg$fail(peg$e38);
      }
      return s0;
    }
    peg$result = peg$startRuleFunction();
    if (options.peg$library) {
      return (
        /** @type {any} */
        {
          peg$result,
          peg$currPos,
          peg$FAILED,
          peg$maxFailExpected,
          peg$maxFailPos
        }
      );
    }
    if (peg$result !== peg$FAILED && peg$currPos === input.length) {
      return peg$result;
    } else {
      if (peg$result !== peg$FAILED && peg$currPos < input.length) {
        peg$fail(peg$endExpectation());
      }
      throw peg$buildStructuredError(
        peg$maxFailExpected,
        peg$maxFailPos < input.length ? input.charAt(peg$maxFailPos) : null,
        peg$maxFailPos < input.length ? peg$computeLocation(peg$maxFailPos, peg$maxFailPos + 1) : peg$computeLocation(peg$maxFailPos, peg$maxFailPos)
      );
    }
  }
  var MASK64 = 0xffffffffffffffffn;
  function rotl(x, k) {
    return (x << k | x >> 64n - k) & 0xffffffffffffffffn;
  }
  function wrappingMul(x, y) {
    return x * y & MASK64;
  }
  function xoroshiro128(state) {
    return function() {
      let s0 = BigInt(state & MASK64);
      let s1 = BigInt(state >> 64n & MASK64);
      const result = wrappingMul(rotl(wrappingMul(s0, 5n), 7n), 9n);
      s1 ^= s0;
      s0 = (rotl(s0, 24n) ^ s1 ^ s1 << 16n) & MASK64;
      s1 = rotl(s1, 37n);
      state = s1 << 64n | s0;
      return result;
    };
  }
  var rand = xoroshiro128(0xa187eb39cdcaed8f31c4b365b102e01en);
  var PIECE_KEYS = Array.from({ length: 2 }, () => Array.from({ length: 6 }, () => Array.from({ length: 128 }, () => rand())));
  var EP_KEYS = Array.from({ length: 8 }, () => rand());
  var CASTLING_KEYS = Array.from({ length: 16 }, () => rand());
  var SIDE_KEY = rand();
  var WHITE = "w";
  var BLACK = "b";
  var PAWN = "p";
  var KNIGHT = "n";
  var BISHOP = "b";
  var ROOK = "r";
  var QUEEN = "q";
  var KING = "k";
  var DEFAULT_POSITION = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  var Move = class {
    color;
    from;
    to;
    piece;
    captured;
    promotion;
    /**
     * @deprecated This field is deprecated and will be removed in version 2.0.0.
     * Please use move descriptor functions instead: `isCapture`, `isPromotion`,
     * `isEnPassant`, `isKingsideCastle`, `isQueensideCastle`, `isCastle`, and
     * `isBigPawn`
     */
    flags;
    san;
    lan;
    before;
    after;
    constructor(chess, internal) {
      const { color, piece, from, to, flags, captured, promotion } = internal;
      const fromAlgebraic = algebraic(from);
      const toAlgebraic = algebraic(to);
      this.color = color;
      this.piece = piece;
      this.from = fromAlgebraic;
      this.to = toAlgebraic;
      this.san = chess["_moveToSan"](internal, chess["_moves"]({ legal: true }));
      this.lan = fromAlgebraic + toAlgebraic;
      this.before = chess.fen();
      chess["_makeMove"](internal);
      this.after = chess.fen();
      chess["_undoMove"]();
      this.flags = "";
      for (const flag in BITS) {
        if (BITS[flag] & flags) {
          this.flags += FLAGS[flag];
        }
      }
      if (captured) {
        this.captured = captured;
      }
      if (promotion) {
        this.promotion = promotion;
        this.lan += promotion;
      }
    }
    isCapture() {
      return this.flags.indexOf(FLAGS["CAPTURE"]) > -1;
    }
    isPromotion() {
      return this.flags.indexOf(FLAGS["PROMOTION"]) > -1;
    }
    isEnPassant() {
      return this.flags.indexOf(FLAGS["EP_CAPTURE"]) > -1;
    }
    isKingsideCastle() {
      return this.flags.indexOf(FLAGS["KSIDE_CASTLE"]) > -1;
    }
    isQueensideCastle() {
      return this.flags.indexOf(FLAGS["QSIDE_CASTLE"]) > -1;
    }
    isBigPawn() {
      return this.flags.indexOf(FLAGS["BIG_PAWN"]) > -1;
    }
  };
  var EMPTY = -1;
  var FLAGS = {
    NORMAL: "n",
    CAPTURE: "c",
    BIG_PAWN: "b",
    EP_CAPTURE: "e",
    PROMOTION: "p",
    KSIDE_CASTLE: "k",
    QSIDE_CASTLE: "q",
    NULL_MOVE: "-"
  };
  var BITS = {
    NORMAL: 1,
    CAPTURE: 2,
    BIG_PAWN: 4,
    EP_CAPTURE: 8,
    PROMOTION: 16,
    KSIDE_CASTLE: 32,
    QSIDE_CASTLE: 64,
    NULL_MOVE: 128
  };
  var SEVEN_TAG_ROSTER = {
    Event: "?",
    Site: "?",
    Date: "????.??.??",
    Round: "?",
    White: "?",
    Black: "?",
    Result: "*"
  };
  var SUPLEMENTAL_TAGS = {
    WhiteTitle: null,
    BlackTitle: null,
    WhiteElo: null,
    BlackElo: null,
    WhiteUSCF: null,
    BlackUSCF: null,
    WhiteNA: null,
    BlackNA: null,
    WhiteType: null,
    BlackType: null,
    EventDate: null,
    EventSponsor: null,
    Section: null,
    Stage: null,
    Board: null,
    Opening: null,
    Variation: null,
    SubVariation: null,
    ECO: null,
    NIC: null,
    Time: null,
    UTCTime: null,
    UTCDate: null,
    TimeControl: null,
    SetUp: null,
    FEN: null,
    Termination: null,
    Annotator: null,
    Mode: null,
    PlyCount: null
  };
  var HEADER_TEMPLATE = {
    ...SEVEN_TAG_ROSTER,
    ...SUPLEMENTAL_TAGS
  };
  var Ox88 = {
    a8: 0,
    b8: 1,
    c8: 2,
    d8: 3,
    e8: 4,
    f8: 5,
    g8: 6,
    h8: 7,
    a7: 16,
    b7: 17,
    c7: 18,
    d7: 19,
    e7: 20,
    f7: 21,
    g7: 22,
    h7: 23,
    a6: 32,
    b6: 33,
    c6: 34,
    d6: 35,
    e6: 36,
    f6: 37,
    g6: 38,
    h6: 39,
    a5: 48,
    b5: 49,
    c5: 50,
    d5: 51,
    e5: 52,
    f5: 53,
    g5: 54,
    h5: 55,
    a4: 64,
    b4: 65,
    c4: 66,
    d4: 67,
    e4: 68,
    f4: 69,
    g4: 70,
    h4: 71,
    a3: 80,
    b3: 81,
    c3: 82,
    d3: 83,
    e3: 84,
    f3: 85,
    g3: 86,
    h3: 87,
    a2: 96,
    b2: 97,
    c2: 98,
    d2: 99,
    e2: 100,
    f2: 101,
    g2: 102,
    h2: 103,
    a1: 112,
    b1: 113,
    c1: 114,
    d1: 115,
    e1: 116,
    f1: 117,
    g1: 118,
    h1: 119
  };
  var PAWN_OFFSETS = {
    b: [16, 32, 17, 15],
    w: [-16, -32, -17, -15]
  };
  var PIECE_OFFSETS = {
    n: [-18, -33, -31, -14, 18, 33, 31, 14],
    b: [-17, -15, 17, 15],
    r: [-16, 1, 16, -1],
    q: [-17, -16, -15, 1, 17, 16, 15, -1],
    k: [-17, -16, -15, 1, 17, 16, 15, -1]
  };
  var ATTACKS = [
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    24,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    20,
    2,
    24,
    2,
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    2,
    53,
    56,
    53,
    2,
    0,
    0,
    0,
    0,
    0,
    0,
    24,
    24,
    24,
    24,
    24,
    24,
    56,
    0,
    56,
    24,
    24,
    24,
    24,
    24,
    24,
    0,
    0,
    0,
    0,
    0,
    0,
    2,
    53,
    56,
    53,
    2,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    20,
    2,
    24,
    2,
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    24,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    0,
    0,
    20,
    0,
    0,
    20,
    0,
    0,
    0,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    0,
    0,
    0,
    20
  ];
  var RAYS = [
    17,
    0,
    0,
    0,
    0,
    0,
    0,
    16,
    0,
    0,
    0,
    0,
    0,
    0,
    15,
    0,
    0,
    17,
    0,
    0,
    0,
    0,
    0,
    16,
    0,
    0,
    0,
    0,
    0,
    15,
    0,
    0,
    0,
    0,
    17,
    0,
    0,
    0,
    0,
    16,
    0,
    0,
    0,
    0,
    15,
    0,
    0,
    0,
    0,
    0,
    0,
    17,
    0,
    0,
    0,
    16,
    0,
    0,
    0,
    15,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    17,
    0,
    0,
    16,
    0,
    0,
    15,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    17,
    0,
    16,
    0,
    15,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    17,
    16,
    15,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    1,
    1,
    1,
    1,
    1,
    1,
    1,
    0,
    -1,
    -1,
    -1,
    -1,
    -1,
    -1,
    -1,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -15,
    -16,
    -17,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -15,
    0,
    -16,
    0,
    -17,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -15,
    0,
    0,
    -16,
    0,
    0,
    -17,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    -15,
    0,
    0,
    0,
    -16,
    0,
    0,
    0,
    -17,
    0,
    0,
    0,
    0,
    0,
    0,
    -15,
    0,
    0,
    0,
    0,
    -16,
    0,
    0,
    0,
    0,
    -17,
    0,
    0,
    0,
    0,
    -15,
    0,
    0,
    0,
    0,
    0,
    -16,
    0,
    0,
    0,
    0,
    0,
    -17,
    0,
    0,
    -15,
    0,
    0,
    0,
    0,
    0,
    0,
    -16,
    0,
    0,
    0,
    0,
    0,
    0,
    -17
  ];
  var PIECE_MASKS = { p: 1, n: 2, b: 4, r: 8, q: 16, k: 32 };
  var SYMBOLS = "pnbrqkPNBRQK";
  var PROMOTIONS = [KNIGHT, BISHOP, ROOK, QUEEN];
  var RANK_1 = 7;
  var RANK_2 = 6;
  var RANK_7 = 1;
  var RANK_8 = 0;
  var SIDES = {
    [KING]: BITS.KSIDE_CASTLE,
    [QUEEN]: BITS.QSIDE_CASTLE
  };
  var ROOKS = {
    w: [
      { square: Ox88.a1, flag: BITS.QSIDE_CASTLE },
      { square: Ox88.h1, flag: BITS.KSIDE_CASTLE }
    ],
    b: [
      { square: Ox88.a8, flag: BITS.QSIDE_CASTLE },
      { square: Ox88.h8, flag: BITS.KSIDE_CASTLE }
    ]
  };
  var SECOND_RANK = { b: RANK_7, w: RANK_2 };
  var SAN_NULLMOVE = "--";
  function rank(square) {
    return square >> 4;
  }
  function file(square) {
    return square & 15;
  }
  function isDigit(c) {
    return "0123456789".indexOf(c) !== -1;
  }
  function algebraic(square) {
    const f = file(square);
    const r = rank(square);
    return "abcdefgh".substring(f, f + 1) + "87654321".substring(r, r + 1);
  }
  function swapColor(color) {
    return color === WHITE ? BLACK : WHITE;
  }
  function validateFen(fen) {
    const tokens = fen.split(/\s+/);
    if (tokens.length !== 6) {
      return {
        ok: false,
        error: "Invalid FEN: must contain six space-delimited fields"
      };
    }
    const moveNumber = parseInt(tokens[5], 10);
    if (isNaN(moveNumber) || moveNumber <= 0) {
      return {
        ok: false,
        error: "Invalid FEN: move number must be a positive integer"
      };
    }
    const halfMoves = parseInt(tokens[4], 10);
    if (isNaN(halfMoves) || halfMoves < 0) {
      return {
        ok: false,
        error: "Invalid FEN: half move counter number must be a non-negative integer"
      };
    }
    if (!/^(-|[abcdefgh][36])$/.test(tokens[3])) {
      return { ok: false, error: "Invalid FEN: en-passant square is invalid" };
    }
    if (/[^kKqQ-]/.test(tokens[2])) {
      return { ok: false, error: "Invalid FEN: castling availability is invalid" };
    }
    if (!/^(w|b)$/.test(tokens[1])) {
      return { ok: false, error: "Invalid FEN: side-to-move is invalid" };
    }
    const rows = tokens[0].split("/");
    if (rows.length !== 8) {
      return {
        ok: false,
        error: "Invalid FEN: piece data does not contain 8 '/'-delimited rows"
      };
    }
    for (let i = 0; i < rows.length; i++) {
      let sumFields = 0;
      let previousWasNumber = false;
      for (let k = 0; k < rows[i].length; k++) {
        if (isDigit(rows[i][k])) {
          if (previousWasNumber) {
            return {
              ok: false,
              error: "Invalid FEN: piece data is invalid (consecutive number)"
            };
          }
          sumFields += parseInt(rows[i][k], 10);
          previousWasNumber = true;
        } else {
          if (!/^[prnbqkPRNBQK]$/.test(rows[i][k])) {
            return {
              ok: false,
              error: "Invalid FEN: piece data is invalid (invalid piece)"
            };
          }
          sumFields += 1;
          previousWasNumber = false;
        }
      }
      if (sumFields !== 8) {
        return {
          ok: false,
          error: "Invalid FEN: piece data is invalid (too many squares in rank)"
        };
      }
    }
    if (tokens[3][1] == "3" && tokens[1] == "w" || tokens[3][1] == "6" && tokens[1] == "b") {
      return { ok: false, error: "Invalid FEN: illegal en-passant square" };
    }
    const kings = [
      { color: "white", regex: /K/g },
      { color: "black", regex: /k/g }
    ];
    for (const { color, regex } of kings) {
      if (!regex.test(tokens[0])) {
        return { ok: false, error: `Invalid FEN: missing ${color} king` };
      }
      if ((tokens[0].match(regex) || []).length > 1) {
        return { ok: false, error: `Invalid FEN: too many ${color} kings` };
      }
    }
    if (Array.from(rows[0] + rows[7]).some((char) => char.toUpperCase() === "P")) {
      return {
        ok: false,
        error: "Invalid FEN: some pawns are on the edge rows"
      };
    }
    return { ok: true };
  }
  function getDisambiguator(move3, moves) {
    const from = move3.from;
    const to = move3.to;
    const piece = move3.piece;
    let ambiguities = 0;
    let sameRank = 0;
    let sameFile = 0;
    for (let i = 0, len = moves.length; i < len; i++) {
      const ambigFrom = moves[i].from;
      const ambigTo = moves[i].to;
      const ambigPiece = moves[i].piece;
      if (piece === ambigPiece && from !== ambigFrom && to === ambigTo) {
        ambiguities++;
        if (rank(from) === rank(ambigFrom)) {
          sameRank++;
        }
        if (file(from) === file(ambigFrom)) {
          sameFile++;
        }
      }
    }
    if (ambiguities > 0) {
      if (sameRank > 0 && sameFile > 0) {
        return algebraic(from);
      } else if (sameFile > 0) {
        return algebraic(from).charAt(1);
      } else {
        return algebraic(from).charAt(0);
      }
    }
    return "";
  }
  function addMove(moves, color, from, to, piece, captured = void 0, flags = BITS.NORMAL) {
    const r = rank(to);
    if (piece === PAWN && (r === RANK_1 || r === RANK_8)) {
      for (let i = 0; i < PROMOTIONS.length; i++) {
        const promotion = PROMOTIONS[i];
        moves.push({
          color,
          from,
          to,
          piece,
          captured,
          promotion,
          flags: flags | BITS.PROMOTION
        });
      }
    } else {
      moves.push({
        color,
        from,
        to,
        piece,
        captured,
        flags
      });
    }
  }
  function inferPieceType(san) {
    let pieceType = san.charAt(0);
    if (pieceType >= "a" && pieceType <= "h") {
      const matches = san.match(/[a-h]\d.*[a-h]\d/);
      if (matches) {
        return void 0;
      }
      return PAWN;
    }
    pieceType = pieceType.toLowerCase();
    if (pieceType === "o") {
      return KING;
    }
    return pieceType;
  }
  function strippedSan(move3) {
    return move3.replace(/=/, "").replace(/[+#]?[?!]*$/, "");
  }
  var Chess = class {
    _board = new Array(128);
    _turn = WHITE;
    _header = {};
    _kings = { w: EMPTY, b: EMPTY };
    _epSquare = -1;
    _halfMoves = 0;
    _moveNumber = 0;
    _history = [];
    _comments = {};
    _castling = { w: 0, b: 0 };
    _hash = 0n;
    // tracks number of times a position has been seen for repetition checking
    _positionCount = /* @__PURE__ */ new Map();
    constructor(fen = DEFAULT_POSITION, { skipValidation = false } = {}) {
      this.load(fen, { skipValidation });
    }
    clear({ preserveHeaders = false } = {}) {
      this._board = new Array(128);
      this._kings = { w: EMPTY, b: EMPTY };
      this._turn = WHITE;
      this._castling = { w: 0, b: 0 };
      this._epSquare = EMPTY;
      this._halfMoves = 0;
      this._moveNumber = 1;
      this._history = [];
      this._comments = {};
      this._header = preserveHeaders ? this._header : { ...HEADER_TEMPLATE };
      this._hash = this._computeHash();
      this._positionCount = /* @__PURE__ */ new Map();
      this._header["SetUp"] = null;
      this._header["FEN"] = null;
    }
    load(fen, { skipValidation = false, preserveHeaders = false } = {}) {
      let tokens = fen.split(/\s+/);
      if (tokens.length >= 2 && tokens.length < 6) {
        const adjustments = ["-", "-", "0", "1"];
        fen = tokens.concat(adjustments.slice(-(6 - tokens.length))).join(" ");
      }
      tokens = fen.split(/\s+/);
      if (!skipValidation) {
        const { ok, error } = validateFen(fen);
        if (!ok) {
          throw new Error(error);
        }
      }
      const position = tokens[0];
      let square = 0;
      this.clear({ preserveHeaders });
      for (let i = 0; i < position.length; i++) {
        const piece = position.charAt(i);
        if (piece === "/") {
          square += 8;
        } else if (isDigit(piece)) {
          square += parseInt(piece, 10);
        } else {
          const color = piece < "a" ? WHITE : BLACK;
          this._put({ type: piece.toLowerCase(), color }, algebraic(square));
          square++;
        }
      }
      this._turn = tokens[1];
      if (tokens[2].indexOf("K") > -1) {
        this._castling.w |= BITS.KSIDE_CASTLE;
      }
      if (tokens[2].indexOf("Q") > -1) {
        this._castling.w |= BITS.QSIDE_CASTLE;
      }
      if (tokens[2].indexOf("k") > -1) {
        this._castling.b |= BITS.KSIDE_CASTLE;
      }
      if (tokens[2].indexOf("q") > -1) {
        this._castling.b |= BITS.QSIDE_CASTLE;
      }
      this._epSquare = tokens[3] === "-" ? EMPTY : Ox88[tokens[3]];
      this._halfMoves = parseInt(tokens[4], 10);
      this._moveNumber = parseInt(tokens[5], 10);
      this._hash = this._computeHash();
      this._updateSetup(fen);
      this._incPositionCount();
    }
    fen({ forceEnpassantSquare = false } = {}) {
      let empty = 0;
      let fen = "";
      for (let i = Ox88.a8; i <= Ox88.h1; i++) {
        if (this._board[i]) {
          if (empty > 0) {
            fen += empty;
            empty = 0;
          }
          const { color, type: piece } = this._board[i];
          fen += color === WHITE ? piece.toUpperCase() : piece.toLowerCase();
        } else {
          empty++;
        }
        if (i + 1 & 136) {
          if (empty > 0) {
            fen += empty;
          }
          if (i !== Ox88.h1) {
            fen += "/";
          }
          empty = 0;
          i += 8;
        }
      }
      let castling = "";
      if (this._castling[WHITE] & BITS.KSIDE_CASTLE) {
        castling += "K";
      }
      if (this._castling[WHITE] & BITS.QSIDE_CASTLE) {
        castling += "Q";
      }
      if (this._castling[BLACK] & BITS.KSIDE_CASTLE) {
        castling += "k";
      }
      if (this._castling[BLACK] & BITS.QSIDE_CASTLE) {
        castling += "q";
      }
      castling = castling || "-";
      let epSquare = "-";
      if (this._epSquare !== EMPTY) {
        if (forceEnpassantSquare) {
          epSquare = algebraic(this._epSquare);
        } else {
          const bigPawnSquare = this._epSquare + (this._turn === WHITE ? 16 : -16);
          const squares = [bigPawnSquare + 1, bigPawnSquare - 1];
          for (const square of squares) {
            if (square & 136) {
              continue;
            }
            const color = this._turn;
            if (this._board[square]?.color === color && this._board[square]?.type === PAWN) {
              this._makeMove({
                color,
                from: square,
                to: this._epSquare,
                piece: PAWN,
                captured: PAWN,
                flags: BITS.EP_CAPTURE
              });
              const isLegal = !this._isKingAttacked(color);
              this._undoMove();
              if (isLegal) {
                epSquare = algebraic(this._epSquare);
                break;
              }
            }
          }
        }
      }
      return [
        fen,
        this._turn,
        castling,
        epSquare,
        this._halfMoves,
        this._moveNumber
      ].join(" ");
    }
    _pieceKey(i) {
      if (!this._board[i]) {
        return 0n;
      }
      const { color, type } = this._board[i];
      const colorIndex = {
        w: 0,
        b: 1
      }[color];
      const typeIndex = {
        p: 0,
        n: 1,
        b: 2,
        r: 3,
        q: 4,
        k: 5
      }[type];
      return PIECE_KEYS[colorIndex][typeIndex][i];
    }
    _epKey() {
      return this._epSquare === EMPTY ? 0n : EP_KEYS[this._epSquare & 7];
    }
    _castlingKey() {
      const index = this._castling.w >> 5 | this._castling.b >> 3;
      return CASTLING_KEYS[index];
    }
    _computeHash() {
      let hash2 = 0n;
      for (let i = Ox88.a8; i <= Ox88.h1; i++) {
        if (i & 136) {
          i += 7;
          continue;
        }
        if (this._board[i]) {
          hash2 ^= this._pieceKey(i);
        }
      }
      hash2 ^= this._epKey();
      hash2 ^= this._castlingKey();
      if (this._turn === "b") {
        hash2 ^= SIDE_KEY;
      }
      return hash2;
    }
    /*
     * Called when the initial board setup is changed with put() or remove().
     * modifies the SetUp and FEN properties of the header object. If the FEN
     * is equal to the default position, the SetUp and FEN are deleted the setup
     * is only updated if history.length is zero, ie moves haven't been made.
     */
    _updateSetup(fen) {
      if (this._history.length > 0)
        return;
      if (fen !== DEFAULT_POSITION) {
        this._header["SetUp"] = "1";
        this._header["FEN"] = fen;
      } else {
        this._header["SetUp"] = null;
        this._header["FEN"] = null;
      }
    }
    reset() {
      this.load(DEFAULT_POSITION);
    }
    get(square) {
      return this._board[Ox88[square]];
    }
    findPiece(piece) {
      const squares = [];
      for (let i = Ox88.a8; i <= Ox88.h1; i++) {
        if (i & 136) {
          i += 7;
          continue;
        }
        if (!this._board[i] || this._board[i]?.color !== piece.color) {
          continue;
        }
        if (this._board[i].color === piece.color && this._board[i].type === piece.type) {
          squares.push(algebraic(i));
        }
      }
      return squares;
    }
    put({ type, color }, square) {
      if (this._put({ type, color }, square)) {
        this._updateCastlingRights();
        this._updateEnPassantSquare();
        this._updateSetup(this.fen());
        return true;
      }
      return false;
    }
    _set(sq, piece) {
      this._hash ^= this._pieceKey(sq);
      this._board[sq] = piece;
      this._hash ^= this._pieceKey(sq);
    }
    _put({ type, color }, square) {
      if (SYMBOLS.indexOf(type.toLowerCase()) === -1) {
        return false;
      }
      if (!(square in Ox88)) {
        return false;
      }
      const sq = Ox88[square];
      if (type == KING && !(this._kings[color] == EMPTY || this._kings[color] == sq)) {
        return false;
      }
      const currentPieceOnSquare = this._board[sq];
      if (currentPieceOnSquare && currentPieceOnSquare.type === KING) {
        this._kings[currentPieceOnSquare.color] = EMPTY;
      }
      this._set(sq, { type, color });
      if (type === KING) {
        this._kings[color] = sq;
      }
      return true;
    }
    _clear(sq) {
      this._hash ^= this._pieceKey(sq);
      delete this._board[sq];
    }
    remove(square) {
      const piece = this.get(square);
      this._clear(Ox88[square]);
      if (piece && piece.type === KING) {
        this._kings[piece.color] = EMPTY;
      }
      this._updateCastlingRights();
      this._updateEnPassantSquare();
      this._updateSetup(this.fen());
      return piece;
    }
    _updateCastlingRights() {
      this._hash ^= this._castlingKey();
      const whiteKingInPlace = this._board[Ox88.e1]?.type === KING && this._board[Ox88.e1]?.color === WHITE;
      const blackKingInPlace = this._board[Ox88.e8]?.type === KING && this._board[Ox88.e8]?.color === BLACK;
      if (!whiteKingInPlace || this._board[Ox88.a1]?.type !== ROOK || this._board[Ox88.a1]?.color !== WHITE) {
        this._castling.w &= -65;
      }
      if (!whiteKingInPlace || this._board[Ox88.h1]?.type !== ROOK || this._board[Ox88.h1]?.color !== WHITE) {
        this._castling.w &= -33;
      }
      if (!blackKingInPlace || this._board[Ox88.a8]?.type !== ROOK || this._board[Ox88.a8]?.color !== BLACK) {
        this._castling.b &= -65;
      }
      if (!blackKingInPlace || this._board[Ox88.h8]?.type !== ROOK || this._board[Ox88.h8]?.color !== BLACK) {
        this._castling.b &= -33;
      }
      this._hash ^= this._castlingKey();
    }
    _updateEnPassantSquare() {
      if (this._epSquare === EMPTY) {
        return;
      }
      const startSquare = this._epSquare + (this._turn === WHITE ? -16 : 16);
      const currentSquare = this._epSquare + (this._turn === WHITE ? 16 : -16);
      const attackers = [currentSquare + 1, currentSquare - 1];
      if (this._board[startSquare] !== null || this._board[this._epSquare] !== null || this._board[currentSquare]?.color !== swapColor(this._turn) || this._board[currentSquare]?.type !== PAWN) {
        this._hash ^= this._epKey();
        this._epSquare = EMPTY;
        return;
      }
      const canCapture = (square) => !(square & 136) && this._board[square]?.color === this._turn && this._board[square]?.type === PAWN;
      if (!attackers.some(canCapture)) {
        this._hash ^= this._epKey();
        this._epSquare = EMPTY;
      }
    }
    _attacked(color, square, verbose) {
      const attackers = [];
      for (let i = Ox88.a8; i <= Ox88.h1; i++) {
        if (i & 136) {
          i += 7;
          continue;
        }
        if (this._board[i] === void 0 || this._board[i].color !== color) {
          continue;
        }
        const piece = this._board[i];
        const difference = i - square;
        if (difference === 0) {
          continue;
        }
        const index = difference + 119;
        if (ATTACKS[index] & PIECE_MASKS[piece.type]) {
          if (piece.type === PAWN) {
            if (difference > 0 && piece.color === WHITE || difference <= 0 && piece.color === BLACK) {
              if (!verbose) {
                return true;
              } else {
                attackers.push(algebraic(i));
              }
            }
            continue;
          }
          if (piece.type === "n" || piece.type === "k") {
            if (!verbose) {
              return true;
            } else {
              attackers.push(algebraic(i));
              continue;
            }
          }
          const offset = RAYS[index];
          let j = i + offset;
          let blocked = false;
          while (j !== square) {
            if (this._board[j] != null) {
              blocked = true;
              break;
            }
            j += offset;
          }
          if (!blocked) {
            if (!verbose) {
              return true;
            } else {
              attackers.push(algebraic(i));
              continue;
            }
          }
        }
      }
      if (verbose) {
        return attackers;
      } else {
        return false;
      }
    }
    attackers(square, attackedBy) {
      if (!attackedBy) {
        return this._attacked(this._turn, Ox88[square], true);
      } else {
        return this._attacked(attackedBy, Ox88[square], true);
      }
    }
    _isKingAttacked(color) {
      const square = this._kings[color];
      return square === -1 ? false : this._attacked(swapColor(color), square);
    }
    hash() {
      return this._hash.toString(16);
    }
    isAttacked(square, attackedBy) {
      return this._attacked(attackedBy, Ox88[square]);
    }
    isCheck() {
      return this._isKingAttacked(this._turn);
    }
    inCheck() {
      return this.isCheck();
    }
    isCheckmate() {
      return this.isCheck() && this._moves().length === 0;
    }
    isStalemate() {
      return !this.isCheck() && this._moves().length === 0;
    }
    isInsufficientMaterial() {
      const pieces = {
        b: 0,
        n: 0,
        r: 0,
        q: 0,
        k: 0,
        p: 0
      };
      const bishops = [];
      let numPieces = 0;
      let squareColor = 0;
      for (let i = Ox88.a8; i <= Ox88.h1; i++) {
        squareColor = (squareColor + 1) % 2;
        if (i & 136) {
          i += 7;
          continue;
        }
        const piece = this._board[i];
        if (piece) {
          pieces[piece.type] = piece.type in pieces ? pieces[piece.type] + 1 : 1;
          if (piece.type === BISHOP) {
            bishops.push(squareColor);
          }
          numPieces++;
        }
      }
      if (numPieces === 2) {
        return true;
      } else if (
        // k vs. kn .... or .... k vs. kb
        numPieces === 3 && (pieces[BISHOP] === 1 || pieces[KNIGHT] === 1)
      ) {
        return true;
      } else if (numPieces === pieces[BISHOP] + 2) {
        let sum = 0;
        const len = bishops.length;
        for (let i = 0; i < len; i++) {
          sum += bishops[i];
        }
        if (sum === 0 || sum === len) {
          return true;
        }
      }
      return false;
    }
    isThreefoldRepetition() {
      return this._getPositionCount(this._hash) >= 3;
    }
    isDrawByFiftyMoves() {
      return this._halfMoves >= 100;
    }
    isDraw() {
      return this.isDrawByFiftyMoves() || this.isStalemate() || this.isInsufficientMaterial() || this.isThreefoldRepetition();
    }
    isGameOver() {
      return this.isCheckmate() || this.isDraw();
    }
    moves({ verbose = false, square = void 0, piece = void 0 } = {}) {
      const moves = this._moves({ square, piece });
      if (verbose) {
        return moves.map((move3) => new Move(this, move3));
      } else {
        return moves.map((move3) => this._moveToSan(move3, moves));
      }
    }
    _moves({ legal = true, piece = void 0, square = void 0 } = {}) {
      const forSquare = square ? square.toLowerCase() : void 0;
      const forPiece = piece?.toLowerCase();
      const moves = [];
      const us = this._turn;
      const them = swapColor(us);
      let firstSquare = Ox88.a8;
      let lastSquare = Ox88.h1;
      let singleSquare = false;
      if (forSquare) {
        if (!(forSquare in Ox88)) {
          return [];
        } else {
          firstSquare = lastSquare = Ox88[forSquare];
          singleSquare = true;
        }
      }
      for (let from = firstSquare; from <= lastSquare; from++) {
        if (from & 136) {
          from += 7;
          continue;
        }
        if (!this._board[from] || this._board[from].color === them) {
          continue;
        }
        const { type } = this._board[from];
        let to;
        if (type === PAWN) {
          if (forPiece && forPiece !== type)
            continue;
          to = from + PAWN_OFFSETS[us][0];
          if (!this._board[to]) {
            addMove(moves, us, from, to, PAWN);
            to = from + PAWN_OFFSETS[us][1];
            if (SECOND_RANK[us] === rank(from) && !this._board[to]) {
              addMove(moves, us, from, to, PAWN, void 0, BITS.BIG_PAWN);
            }
          }
          for (let j = 2; j < 4; j++) {
            to = from + PAWN_OFFSETS[us][j];
            if (to & 136)
              continue;
            if (this._board[to]?.color === them) {
              addMove(moves, us, from, to, PAWN, this._board[to].type, BITS.CAPTURE);
            } else if (to === this._epSquare) {
              addMove(moves, us, from, to, PAWN, PAWN, BITS.EP_CAPTURE);
            }
          }
        } else {
          if (forPiece && forPiece !== type)
            continue;
          for (let j = 0, len = PIECE_OFFSETS[type].length; j < len; j++) {
            const offset = PIECE_OFFSETS[type][j];
            to = from;
            while (true) {
              to += offset;
              if (to & 136)
                break;
              if (!this._board[to]) {
                addMove(moves, us, from, to, type);
              } else {
                if (this._board[to].color === us)
                  break;
                addMove(moves, us, from, to, type, this._board[to].type, BITS.CAPTURE);
                break;
              }
              if (type === KNIGHT || type === KING)
                break;
            }
          }
        }
      }
      if (forPiece === void 0 || forPiece === KING) {
        if (!singleSquare || lastSquare === this._kings[us]) {
          if (this._castling[us] & BITS.KSIDE_CASTLE) {
            const castlingFrom = this._kings[us];
            const castlingTo = castlingFrom + 2;
            if (!this._board[castlingFrom + 1] && !this._board[castlingTo] && !this._attacked(them, this._kings[us]) && !this._attacked(them, castlingFrom + 1) && !this._attacked(them, castlingTo)) {
              addMove(moves, us, this._kings[us], castlingTo, KING, void 0, BITS.KSIDE_CASTLE);
            }
          }
          if (this._castling[us] & BITS.QSIDE_CASTLE) {
            const castlingFrom = this._kings[us];
            const castlingTo = castlingFrom - 2;
            if (!this._board[castlingFrom - 1] && !this._board[castlingFrom - 2] && !this._board[castlingFrom - 3] && !this._attacked(them, this._kings[us]) && !this._attacked(them, castlingFrom - 1) && !this._attacked(them, castlingTo)) {
              addMove(moves, us, this._kings[us], castlingTo, KING, void 0, BITS.QSIDE_CASTLE);
            }
          }
        }
      }
      if (!legal || this._kings[us] === -1) {
        return moves;
      }
      const legalMoves = [];
      for (let i = 0, len = moves.length; i < len; i++) {
        this._makeMove(moves[i]);
        if (!this._isKingAttacked(us)) {
          legalMoves.push(moves[i]);
        }
        this._undoMove();
      }
      return legalMoves;
    }
    move(move3, { strict = false } = {}) {
      let moveObj = null;
      if (typeof move3 === "string") {
        moveObj = this._moveFromSan(move3, strict);
      } else if (move3 === null) {
        moveObj = this._moveFromSan(SAN_NULLMOVE, strict);
      } else if (typeof move3 === "object") {
        const moves = this._moves();
        for (let i = 0, len = moves.length; i < len; i++) {
          if (move3.from === algebraic(moves[i].from) && move3.to === algebraic(moves[i].to) && (!("promotion" in moves[i]) || move3.promotion === moves[i].promotion)) {
            moveObj = moves[i];
            break;
          }
        }
      }
      if (!moveObj) {
        if (typeof move3 === "string") {
          throw new Error(`Invalid move: ${move3}`);
        } else {
          throw new Error(`Invalid move: ${JSON.stringify(move3)}`);
        }
      }
      if (this.isCheck() && moveObj.flags & BITS.NULL_MOVE) {
        throw new Error("Null move not allowed when in check");
      }
      const prettyMove = new Move(this, moveObj);
      this._makeMove(moveObj);
      this._incPositionCount();
      return prettyMove;
    }
    _push(move3) {
      this._history.push({
        move: move3,
        kings: { b: this._kings.b, w: this._kings.w },
        turn: this._turn,
        castling: { b: this._castling.b, w: this._castling.w },
        epSquare: this._epSquare,
        halfMoves: this._halfMoves,
        moveNumber: this._moveNumber
      });
    }
    _movePiece(from, to) {
      this._hash ^= this._pieceKey(from);
      this._board[to] = this._board[from];
      delete this._board[from];
      this._hash ^= this._pieceKey(to);
    }
    _makeMove(move3) {
      const us = this._turn;
      const them = swapColor(us);
      this._push(move3);
      if (move3.flags & BITS.NULL_MOVE) {
        if (us === BLACK) {
          this._moveNumber++;
        }
        this._halfMoves++;
        this._turn = them;
        this._epSquare = EMPTY;
        return;
      }
      this._hash ^= this._epKey();
      this._hash ^= this._castlingKey();
      if (move3.captured) {
        this._hash ^= this._pieceKey(move3.to);
      }
      this._movePiece(move3.from, move3.to);
      if (move3.flags & BITS.EP_CAPTURE) {
        if (this._turn === BLACK) {
          this._clear(move3.to - 16);
        } else {
          this._clear(move3.to + 16);
        }
      }
      if (move3.promotion) {
        this._clear(move3.to);
        this._set(move3.to, { type: move3.promotion, color: us });
      }
      if (this._board[move3.to].type === KING) {
        this._kings[us] = move3.to;
        if (move3.flags & BITS.KSIDE_CASTLE) {
          const castlingTo = move3.to - 1;
          const castlingFrom = move3.to + 1;
          this._movePiece(castlingFrom, castlingTo);
        } else if (move3.flags & BITS.QSIDE_CASTLE) {
          const castlingTo = move3.to + 1;
          const castlingFrom = move3.to - 2;
          this._movePiece(castlingFrom, castlingTo);
        }
        this._castling[us] = 0;
      }
      if (this._castling[us]) {
        for (let i = 0, len = ROOKS[us].length; i < len; i++) {
          if (move3.from === ROOKS[us][i].square && this._castling[us] & ROOKS[us][i].flag) {
            this._castling[us] ^= ROOKS[us][i].flag;
            break;
          }
        }
      }
      if (this._castling[them]) {
        for (let i = 0, len = ROOKS[them].length; i < len; i++) {
          if (move3.to === ROOKS[them][i].square && this._castling[them] & ROOKS[them][i].flag) {
            this._castling[them] ^= ROOKS[them][i].flag;
            break;
          }
        }
      }
      this._hash ^= this._castlingKey();
      if (move3.flags & BITS.BIG_PAWN) {
        let epSquare;
        if (us === BLACK) {
          epSquare = move3.to - 16;
        } else {
          epSquare = move3.to + 16;
        }
        if (!(move3.to - 1 & 136) && this._board[move3.to - 1]?.type === PAWN && this._board[move3.to - 1]?.color === them || !(move3.to + 1 & 136) && this._board[move3.to + 1]?.type === PAWN && this._board[move3.to + 1]?.color === them) {
          this._epSquare = epSquare;
          this._hash ^= this._epKey();
        } else {
          this._epSquare = EMPTY;
        }
      } else {
        this._epSquare = EMPTY;
      }
      if (move3.piece === PAWN) {
        this._halfMoves = 0;
      } else if (move3.flags & (BITS.CAPTURE | BITS.EP_CAPTURE)) {
        this._halfMoves = 0;
      } else {
        this._halfMoves++;
      }
      if (us === BLACK) {
        this._moveNumber++;
      }
      this._turn = them;
      this._hash ^= SIDE_KEY;
    }
    undo() {
      const hash2 = this._hash;
      const move3 = this._undoMove();
      if (move3) {
        const prettyMove = new Move(this, move3);
        this._decPositionCount(hash2);
        return prettyMove;
      }
      return null;
    }
    _undoMove() {
      const old = this._history.pop();
      if (old === void 0) {
        return null;
      }
      this._hash ^= this._epKey();
      this._hash ^= this._castlingKey();
      const move3 = old.move;
      this._kings = old.kings;
      this._turn = old.turn;
      this._castling = old.castling;
      this._epSquare = old.epSquare;
      this._halfMoves = old.halfMoves;
      this._moveNumber = old.moveNumber;
      this._hash ^= this._epKey();
      this._hash ^= this._castlingKey();
      this._hash ^= SIDE_KEY;
      const us = this._turn;
      const them = swapColor(us);
      if (move3.flags & BITS.NULL_MOVE) {
        return move3;
      }
      this._movePiece(move3.to, move3.from);
      if (move3.piece) {
        this._clear(move3.from);
        this._set(move3.from, { type: move3.piece, color: us });
      }
      if (move3.captured) {
        if (move3.flags & BITS.EP_CAPTURE) {
          let index;
          if (us === BLACK) {
            index = move3.to - 16;
          } else {
            index = move3.to + 16;
          }
          this._set(index, { type: PAWN, color: them });
        } else {
          this._set(move3.to, { type: move3.captured, color: them });
        }
      }
      if (move3.flags & (BITS.KSIDE_CASTLE | BITS.QSIDE_CASTLE)) {
        let castlingTo, castlingFrom;
        if (move3.flags & BITS.KSIDE_CASTLE) {
          castlingTo = move3.to + 1;
          castlingFrom = move3.to - 1;
        } else {
          castlingTo = move3.to - 2;
          castlingFrom = move3.to + 1;
        }
        this._movePiece(castlingFrom, castlingTo);
      }
      return move3;
    }
    pgn({ newline = "\n", maxWidth = 0 } = {}) {
      const result = [];
      let headerExists = false;
      for (const i in this._header) {
        const headerTag = this._header[i];
        if (headerTag)
          result.push(`[${i} "${this._header[i]}"]` + newline);
        headerExists = true;
      }
      if (headerExists && this._history.length) {
        result.push(newline);
      }
      const appendComment = (moveString2) => {
        const comment = this._comments[this.fen()];
        if (typeof comment !== "undefined") {
          const delimiter = moveString2.length > 0 ? " " : "";
          moveString2 = `${moveString2}${delimiter}{${comment}}`;
        }
        return moveString2;
      };
      const reversedHistory = [];
      while (this._history.length > 0) {
        reversedHistory.push(this._undoMove());
      }
      const moves = [];
      let moveString = "";
      if (reversedHistory.length === 0) {
        moves.push(appendComment(""));
      }
      while (reversedHistory.length > 0) {
        moveString = appendComment(moveString);
        const move3 = reversedHistory.pop();
        if (!move3) {
          break;
        }
        if (!this._history.length && move3.color === "b") {
          const prefix = `${this._moveNumber}. ...`;
          moveString = moveString ? `${moveString} ${prefix}` : prefix;
        } else if (move3.color === "w") {
          if (moveString.length) {
            moves.push(moveString);
          }
          moveString = this._moveNumber + ".";
        }
        moveString = moveString + " " + this._moveToSan(move3, this._moves({ legal: true }));
        this._makeMove(move3);
      }
      if (moveString.length) {
        moves.push(appendComment(moveString));
      }
      moves.push(this._header.Result || "*");
      if (maxWidth === 0) {
        return result.join("") + moves.join(" ");
      }
      const strip = function() {
        if (result.length > 0 && result[result.length - 1] === " ") {
          result.pop();
          return true;
        }
        return false;
      };
      const wrapComment = function(width, move3) {
        for (const token of move3.split(" ")) {
          if (!token) {
            continue;
          }
          if (width + token.length > maxWidth) {
            while (strip()) {
              width--;
            }
            result.push(newline);
            width = 0;
          }
          result.push(token);
          width += token.length;
          result.push(" ");
          width++;
        }
        if (strip()) {
          width--;
        }
        return width;
      };
      let currentWidth = 0;
      for (let i = 0; i < moves.length; i++) {
        if (currentWidth + moves[i].length > maxWidth) {
          if (moves[i].includes("{")) {
            currentWidth = wrapComment(currentWidth, moves[i]);
            continue;
          }
        }
        if (currentWidth + moves[i].length > maxWidth && i !== 0) {
          if (result[result.length - 1] === " ") {
            result.pop();
          }
          result.push(newline);
          currentWidth = 0;
        } else if (i !== 0) {
          result.push(" ");
          currentWidth++;
        }
        result.push(moves[i]);
        currentWidth += moves[i].length;
      }
      return result.join("");
    }
    /**
     * @deprecated Use `setHeader` and `getHeaders` instead. This method will return null header tags (which is not what you want)
     */
    header(...args) {
      for (let i = 0; i < args.length; i += 2) {
        if (typeof args[i] === "string" && typeof args[i + 1] === "string") {
          this._header[args[i]] = args[i + 1];
        }
      }
      return this._header;
    }
    // TODO: value validation per spec
    setHeader(key, value) {
      this._header[key] = value ?? SEVEN_TAG_ROSTER[key] ?? null;
      return this.getHeaders();
    }
    removeHeader(key) {
      if (key in this._header) {
        this._header[key] = SEVEN_TAG_ROSTER[key] || null;
        return true;
      }
      return false;
    }
    // return only non-null headers (omit placemarker nulls)
    getHeaders() {
      const nonNullHeaders = {};
      for (const [key, value] of Object.entries(this._header)) {
        if (value !== null) {
          nonNullHeaders[key] = value;
        }
      }
      return nonNullHeaders;
    }
    loadPgn(pgn2, { strict = false, newlineChar = "\r?\n" } = {}) {
      if (newlineChar !== "\r?\n") {
        pgn2 = pgn2.replace(new RegExp(newlineChar, "g"), "\n");
      }
      const parsedPgn = peg$parse(pgn2);
      this.reset();
      const headers = parsedPgn.headers;
      let fen = "";
      for (const key in headers) {
        if (key.toLowerCase() === "fen") {
          fen = headers[key];
        }
        this.header(key, headers[key]);
      }
      if (!strict) {
        if (fen) {
          this.load(fen, { preserveHeaders: true });
        }
      } else {
        if (headers["SetUp"] === "1") {
          if (!("FEN" in headers)) {
            throw new Error("Invalid PGN: FEN tag must be supplied with SetUp tag");
          }
          this.load(headers["FEN"], { preserveHeaders: true });
        }
      }
      let node2 = parsedPgn.root;
      while (node2) {
        if (node2.move) {
          const move3 = this._moveFromSan(node2.move, strict);
          if (move3 == null) {
            throw new Error(`Invalid move in PGN: ${node2.move}`);
          } else {
            this._makeMove(move3);
            this._incPositionCount();
          }
        }
        if (node2.comment !== void 0) {
          this._comments[this.fen()] = node2.comment;
        }
        node2 = node2.variations[0];
      }
      const result = parsedPgn.result;
      if (result && Object.keys(this._header).length && this._header["Result"] !== result) {
        this.setHeader("Result", result);
      }
    }
    /*
     * Convert a move from 0x88 coordinates to Standard Algebraic Notation
     * (SAN)
     *
     * @param {boolean} strict Use the strict SAN parser. It will throw errors
     * on overly disambiguated moves (see below):
     *
     * r1bqkbnr/ppp2ppp/2n5/1B1pP3/4P3/8/PPPP2PP/RNBQK1NR b KQkq - 2 4
     * 4. ... Nge7 is overly disambiguated because the knight on c6 is pinned
     * 4. ... Ne7 is technically the valid SAN
     */
    _moveToSan(move3, moves) {
      let output = "";
      if (move3.flags & BITS.KSIDE_CASTLE) {
        output = "O-O";
      } else if (move3.flags & BITS.QSIDE_CASTLE) {
        output = "O-O-O";
      } else if (move3.flags & BITS.NULL_MOVE) {
        return SAN_NULLMOVE;
      } else {
        if (move3.piece !== PAWN) {
          const disambiguator = getDisambiguator(move3, moves);
          output += move3.piece.toUpperCase() + disambiguator;
        }
        if (move3.flags & (BITS.CAPTURE | BITS.EP_CAPTURE)) {
          if (move3.piece === PAWN) {
            output += algebraic(move3.from)[0];
          }
          output += "x";
        }
        output += algebraic(move3.to);
        if (move3.promotion) {
          output += "=" + move3.promotion.toUpperCase();
        }
      }
      this._makeMove(move3);
      if (this.isCheck()) {
        if (this.isCheckmate()) {
          output += "#";
        } else {
          output += "+";
        }
      }
      this._undoMove();
      return output;
    }
    // convert a move from Standard Algebraic Notation (SAN) to 0x88 coordinates
    _moveFromSan(move3, strict = false) {
      let cleanMove = strippedSan(move3);
      if (!strict) {
        if (cleanMove === "0-0") {
          cleanMove = "O-O";
        } else if (cleanMove === "0-0-0") {
          cleanMove = "O-O-O";
        }
      }
      if (cleanMove == SAN_NULLMOVE) {
        const res = {
          color: this._turn,
          from: 0,
          to: 0,
          piece: "k",
          flags: BITS.NULL_MOVE
        };
        return res;
      }
      let pieceType = inferPieceType(cleanMove);
      let moves = this._moves({ legal: true, piece: pieceType });
      for (let i = 0, len = moves.length; i < len; i++) {
        if (cleanMove === strippedSan(this._moveToSan(moves[i], moves))) {
          return moves[i];
        }
      }
      if (strict) {
        return null;
      }
      let piece = void 0;
      let matches = void 0;
      let from = void 0;
      let to = void 0;
      let promotion = void 0;
      let overlyDisambiguated = false;
      matches = cleanMove.match(/([pnbrqkPNBRQK])?([a-h][1-8])x?-?([a-h][1-8])([qrbnQRBN])?/);
      if (matches) {
        piece = matches[1];
        from = matches[2];
        to = matches[3];
        promotion = matches[4];
        if (from.length == 1) {
          overlyDisambiguated = true;
        }
      } else {
        matches = cleanMove.match(/([pnbrqkPNBRQK])?([a-h]?[1-8]?)x?-?([a-h][1-8])([qrbnQRBN])?/);
        if (matches) {
          piece = matches[1];
          from = matches[2];
          to = matches[3];
          promotion = matches[4];
          if (from.length == 1) {
            overlyDisambiguated = true;
          }
        }
      }
      pieceType = inferPieceType(cleanMove);
      moves = this._moves({
        legal: true,
        piece: piece ? piece : pieceType
      });
      if (!to) {
        return null;
      }
      for (let i = 0, len = moves.length; i < len; i++) {
        if (!from) {
          if (cleanMove === strippedSan(this._moveToSan(moves[i], moves)).replace("x", "")) {
            return moves[i];
          }
        } else if ((!piece || piece.toLowerCase() == moves[i].piece) && Ox88[from] == moves[i].from && Ox88[to] == moves[i].to && (!promotion || promotion.toLowerCase() == moves[i].promotion)) {
          return moves[i];
        } else if (overlyDisambiguated) {
          const square = algebraic(moves[i].from);
          if ((!piece || piece.toLowerCase() == moves[i].piece) && Ox88[to] == moves[i].to && (from == square[0] || from == square[1]) && (!promotion || promotion.toLowerCase() == moves[i].promotion)) {
            return moves[i];
          }
        }
      }
      return null;
    }
    ascii() {
      let s = "   +------------------------+\n";
      for (let i = Ox88.a8; i <= Ox88.h1; i++) {
        if (file(i) === 0) {
          s += " " + "87654321"[rank(i)] + " |";
        }
        if (this._board[i]) {
          const piece = this._board[i].type;
          const color = this._board[i].color;
          const symbol = color === WHITE ? piece.toUpperCase() : piece.toLowerCase();
          s += " " + symbol + " ";
        } else {
          s += " . ";
        }
        if (i + 1 & 136) {
          s += "|\n";
          i += 8;
        }
      }
      s += "   +------------------------+\n";
      s += "     a  b  c  d  e  f  g  h";
      return s;
    }
    perft(depth) {
      const moves = this._moves({ legal: false });
      let nodes = 0;
      const color = this._turn;
      for (let i = 0, len = moves.length; i < len; i++) {
        this._makeMove(moves[i]);
        if (!this._isKingAttacked(color)) {
          if (depth - 1 > 0) {
            nodes += this.perft(depth - 1);
          } else {
            nodes++;
          }
        }
        this._undoMove();
      }
      return nodes;
    }
    setTurn(color) {
      if (this._turn == color) {
        return false;
      }
      this.move("--");
      return true;
    }
    turn() {
      return this._turn;
    }
    board() {
      const output = [];
      let row = [];
      for (let i = Ox88.a8; i <= Ox88.h1; i++) {
        if (this._board[i] == null) {
          row.push(null);
        } else {
          row.push({
            square: algebraic(i),
            type: this._board[i].type,
            color: this._board[i].color
          });
        }
        if (i + 1 & 136) {
          output.push(row);
          row = [];
          i += 8;
        }
      }
      return output;
    }
    squareColor(square) {
      if (square in Ox88) {
        const sq = Ox88[square];
        return (rank(sq) + file(sq)) % 2 === 0 ? "light" : "dark";
      }
      return null;
    }
    history({ verbose = false } = {}) {
      const reversedHistory = [];
      const moveHistory = [];
      while (this._history.length > 0) {
        reversedHistory.push(this._undoMove());
      }
      while (true) {
        const move3 = reversedHistory.pop();
        if (!move3) {
          break;
        }
        if (verbose) {
          moveHistory.push(new Move(this, move3));
        } else {
          moveHistory.push(this._moveToSan(move3, this._moves()));
        }
        this._makeMove(move3);
      }
      return moveHistory;
    }
    /*
     * Keeps track of position occurrence counts for the purpose of repetition
     * checking. Old positions are removed from the map if their counts are reduced to 0.
     */
    _getPositionCount(hash2) {
      return this._positionCount.get(hash2) ?? 0;
    }
    _incPositionCount() {
      this._positionCount.set(this._hash, (this._positionCount.get(this._hash) ?? 0) + 1);
    }
    _decPositionCount(hash2) {
      const currentCount = this._positionCount.get(hash2) ?? 0;
      if (currentCount === 1) {
        this._positionCount.delete(hash2);
      } else {
        this._positionCount.set(hash2, currentCount - 1);
      }
    }
    _pruneComments() {
      const reversedHistory = [];
      const currentComments = {};
      const copyComment = (fen) => {
        if (fen in this._comments) {
          currentComments[fen] = this._comments[fen];
        }
      };
      while (this._history.length > 0) {
        reversedHistory.push(this._undoMove());
      }
      copyComment(this.fen());
      while (true) {
        const move3 = reversedHistory.pop();
        if (!move3) {
          break;
        }
        this._makeMove(move3);
        copyComment(this.fen());
      }
      this._comments = currentComments;
    }
    getComment() {
      return this._comments[this.fen()];
    }
    setComment(comment) {
      this._comments[this.fen()] = comment.replace("{", "[").replace("}", "]");
    }
    /**
     * @deprecated Renamed to `removeComment` for consistency
     */
    deleteComment() {
      return this.removeComment();
    }
    removeComment() {
      const comment = this._comments[this.fen()];
      delete this._comments[this.fen()];
      return comment;
    }
    getComments() {
      this._pruneComments();
      return Object.keys(this._comments).map((fen) => {
        return { fen, comment: this._comments[fen] };
      });
    }
    /**
     * @deprecated Renamed to `removeComments` for consistency
     */
    deleteComments() {
      return this.removeComments();
    }
    removeComments() {
      this._pruneComments();
      return Object.keys(this._comments).map((fen) => {
        const comment = this._comments[fen];
        delete this._comments[fen];
        return { fen, comment };
      });
    }
    setCastlingRights(color, rights) {
      for (const side of [KING, QUEEN]) {
        if (rights[side] !== void 0) {
          if (rights[side]) {
            this._castling[color] |= SIDES[side];
          } else {
            this._castling[color] &= ~SIDES[side];
          }
        }
      }
      this._updateCastlingRights();
      const result = this.getCastlingRights(color);
      return (rights[KING] === void 0 || rights[KING] === result[KING]) && (rights[QUEEN] === void 0 || rights[QUEEN] === result[QUEEN]);
    }
    getCastlingRights(color) {
      return {
        [KING]: (this._castling[color] & SIDES[KING]) !== 0,
        [QUEEN]: (this._castling[color] & SIDES[QUEEN]) !== 0
      };
    }
    moveNumber() {
      return this._moveNumber;
    }
  };

  // src/util.js
  var FR = { K: "R", Q: "D", R: "T", B: "F", N: "C" };
  function sanFr(san) {
    if (!san) return "";
    return san.replace(/[KQRBN]/g, (c) => FR[c]);
  }
  var $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === void 0 || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "html") el.innerHTML = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === void 0 || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }
  function toCp(score) {
    if (!score) return 0;
    if (score.mate !== void 0 && score.mate !== null) return score.mate > 0 ? 1e4 - score.mate * 10 : -1e4 - score.mate * 10;
    return score.cp;
  }
  function winPct(cp) {
    const c = Math.max(-1e3, Math.min(1e3, cp));
    return 50 + 50 * (2 / (1 + Math.exp(-368208e-8 * c)) - 1);
  }
  function moveAccuracy(winBefore, winAfter) {
    const diff2 = Math.max(0, winBefore - winAfter);
    return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * diff2) - 3.1669));
  }
  function classify(winBefore, winAfter) {
    const loss = winBefore - winAfter;
    if (loss >= 30) return "gaffe";
    if (loss >= 20) return "erreur";
    if (loss >= 10) return "imprecision";
    return null;
  }
  var SYMBOL = { gaffe: "??", erreur: "?", imprecision: "?!" };
  var LABEL = { gaffe: "Gaffe", erreur: "Erreur", imprecision: "Impr\xE9cision" };
  function fmtScore(score, whitePov2 = true) {
    if (!score) return "\u2026";
    if (score.mate !== void 0 && score.mate !== null) {
      const m = whitePov2 ? score.mate : -score.mate;
      return (m > 0 ? "#" : "#-") + Math.abs(m);
    }
    const v = (whitePov2 ? score.cp : -score.cp) / 100;
    const s = (v > 0 ? "+" : v < 0 ? "\u2212" : "") + Math.abs(v).toFixed(1).replace(".", ",");
    return s === "\u22120,0" || s === "+0,0" ? "0,0" : s;
  }
  function pvToFr(fen, pv, max = 8) {
    const c = new Chess(fen);
    const parts = [];
    let num = parseInt(fen.split(" ")[5] || "1", 10);
    let first = true;
    for (const uci of pv.slice(0, max)) {
      const mv = { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] };
      let m;
      try {
        m = c.move(mv);
      } catch {
        break;
      }
      if (m.color === "w") parts.push(`${num}.${sanFr(m.san)}`);
      else {
        parts.push(first ? `${num}\u2026${sanFr(m.san)}` : sanFr(m.san));
        num++;
      }
      first = false;
    }
    return parts.join(" ");
  }
  function uciToMove(uci) {
    return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || void 0 };
  }
  function fmtDate(ts) {
    const d = new Date(ts);
    return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
  }
  function fmtDateLong(ts) {
    return new Date(ts).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
  }
  function fmtClock(ms) {
    if (ms === null || ms === void 0) return "\u2014";
    ms = Math.max(0, ms);
    const s = Math.ceil(ms / 1e3);
    if (ms < 1e4) return `0:${(ms / 1e3).toFixed(1).padStart(4, "0")}`.replace(".", ",");
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, "0")}`;
  }
  function splitPgn(text) {
    const t = text.replace(/\r/g, "").trim();
    if (!t) return [];
    const parts = t.split(/\n\s*\n(?=\[)/);
    return parts.map((p) => p.trim()).filter(Boolean);
  }
  function cleanPgn(t) {
    const lines = t.replace(/\r/g, "").split("\n");
    const tags = lines.filter((l) => /^\s*\[/.test(l)).join("\n");
    let body = lines.filter((l) => !/^\s*\[/.test(l)).join("\n");
    body = body.replace(/\{[^}]*\}/g, " ").replace(/;[^\n]*/g, " ");
    let prev;
    do {
      prev = body;
      body = body.replace(/\([^()]*\)/g, " ");
    } while (body !== prev);
    body = body.replace(/\$\d+/g, " ").replace(/[!?]+/g, "").replace(/\s+/g, " ").trim();
    return tags + "\n\n" + body;
  }
  function gameToPgn(g) {
    const tags = {
      Event: g.event || "Partie \xC9chiquier",
      Site: g.site || "\xC9chiquier",
      Date: new Date(g.date).toISOString().slice(0, 10).replace(/-/g, "."),
      Round: "-",
      White: g.white,
      Black: g.black,
      Result: g.result
    };
    if (g.startFen) {
      tags.SetUp = "1";
      tags.FEN = g.startFen;
    }
    if (g.eco) tags.ECO = g.eco;
    if (g.opening) tags.Opening = g.opening;
    if (g.timeControl) tags.TimeControl = g.timeControl;
    let s = Object.entries(tags).map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join("\n") + "\n\n";
    const c = new Chess(g.startFen || void 0);
    let num = c.moveNumber();
    let line = "";
    let first = true;
    for (const san of g.moves) {
      const turn = c.turn();
      let m;
      try {
        m = c.move(san);
      } catch {
        break;
      }
      if (turn === "w") line += `${num}. ${m.san} `;
      else {
        line += (first ? `${num}... ` : "") + `${m.san} `;
        num++;
      }
      first = false;
    }
    s += (line + g.result).replace(/(.{1,78})(\s|$)/g, "$1\n");
    return s.trim() + "\n";
  }
  var OPEN = null;
  function setOpenings(map) {
    OPEN = map;
  }
  var key4 = (fen) => fen.split(" ").slice(0, 4).join(" ");
  function findOpening(startFen, sans) {
    if (!OPEN || startFen) return null;
    const c = new Chess();
    let found = null;
    for (let i = 0; i < Math.min(sans.length, 40); i++) {
      try {
        c.move(sans[i]);
      } catch {
        break;
      }
      const o = OPEN[key4(c.fen())];
      if (o) found = o;
    }
    return found;
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  var VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  function material(fen) {
    const board = fen.split(" ")[0];
    let w = 0, b = 0;
    for (const ch of board) {
      const l = ch.toLowerCase();
      if (VAL[l] !== void 0) {
        if (ch === l) b += VAL[l];
        else w += VAL[l];
      }
    }
    return { w, b };
  }

  // src/shared.js
  var _play = null;
  var _ana = null;
  var engines = {
    get play() {
      return _play || (_play = new Engine("jeu"));
    },
    get analysis() {
      return _ana || (_ana = new Engine("analyse"));
    }
  };
  var nav = { go: () => {
  } };
  var toastTimer = null;
  function toast(msg, ms = 2600) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), ms);
  }
  function modal(title, body, buttons = []) {
    return new Promise((res) => {
      const close = (v) => {
        back.remove();
        document.removeEventListener("keydown", onKey);
        res(v);
      };
      const onKey = (e) => {
        if (e.key === "Escape") close(null);
      };
      const back = h(
        "div",
        { class: "modal-back", onclick: (e) => {
          if (e.target === back) close(null);
        } },
        h(
          "div",
          { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title },
          h("h2", {}, title),
          body,
          h(
            "div",
            { style: { display: "flex", gap: "10px", justifyContent: "flex-end" } },
            ...buttons.map((b) => h("button", { class: "btn " + (b.cls || ""), onclick: () => close(b.value) }, b.label))
          )
        )
      );
      document.body.append(back);
      document.addEventListener("keydown", onKey);
      const first = back.querySelector(".btn.primary") || back.querySelector("button");
      if (first) first.focus();
    });
  }
  function confirmBox(title, text, okLabel = "Confirmer", danger = false) {
    return modal(title, h("div", { class: "muted", style: { lineHeight: "1.5" } }, text), [
      { label: "Annuler", value: false, cls: "ghost" },
      { label: okLabel, value: true, cls: danger ? "danger" : "primary" }
    ]);
  }
  var ICON = {
    bulb: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/></svg>'
  };

  // node_modules/chessground/dist/types.js
  var colors = ["white", "black"];
  var files = ["a", "b", "c", "d", "e", "f", "g", "h"];
  var ranks = ["1", "2", "3", "4", "5", "6", "7", "8"];

  // node_modules/chessground/dist/util.js
  var invRanks = [...ranks].reverse();
  var allKeys = Array.prototype.concat(...files.map((c) => ranks.map((r) => c + r)));
  var pos2key = (pos) => allKeys[8 * pos[0] + pos[1]];
  var key2pos = (k) => [k.charCodeAt(0) - 97, k.charCodeAt(1) - 49];
  var allPos = allKeys.map(key2pos);
  function memo(f) {
    let v;
    const ret = () => {
      if (v === void 0)
        v = f();
      return v;
    };
    ret.clear = () => {
      v = void 0;
    };
    return ret;
  }
  var timer = () => {
    let startAt;
    return {
      start() {
        startAt = performance.now();
      },
      cancel() {
        startAt = void 0;
      },
      stop() {
        if (!startAt)
          return 0;
        const time = performance.now() - startAt;
        startAt = void 0;
        return time;
      }
    };
  };
  var opposite = (c) => c === "white" ? "black" : "white";
  var distanceSq = (pos1, pos2) => {
    const dx = pos1[0] - pos2[0], dy = pos1[1] - pos2[1];
    return dx * dx + dy * dy;
  };
  var samePiece = (p1, p2) => p1.role === p2.role && p1.color === p2.color;
  var posToTranslate = (bounds) => (pos, asWhite) => [
    (asWhite ? pos[0] : 7 - pos[0]) * bounds.width / 8,
    (asWhite ? 7 - pos[1] : pos[1]) * bounds.height / 8
  ];
  var translate = (el, pos) => {
    el.style.transform = `translate(${pos[0]}px,${pos[1]}px)`;
  };
  var translateAndScale = (el, pos, scale = 1) => {
    el.style.transform = `translate(${pos[0]}px,${pos[1]}px) scale(${scale})`;
  };
  var setVisible = (el, v) => {
    el.style.visibility = v ? "visible" : "hidden";
  };
  var eventPosition = (e) => {
    var _a;
    if (e.clientX || e.clientX === 0)
      return [e.clientX, e.clientY];
    if ((_a = e.targetTouches) === null || _a === void 0 ? void 0 : _a[0])
      return [e.targetTouches[0].clientX, e.targetTouches[0].clientY];
    return;
  };
  var isRightButton = (e) => e.button === 2;
  var createEl = (tagName, className) => {
    const el = document.createElement(tagName);
    if (className)
      el.className = className;
    return el;
  };
  function computeSquareCenter(key, asWhite, bounds) {
    const pos = key2pos(key);
    if (!asWhite) {
      pos[0] = 7 - pos[0];
      pos[1] = 7 - pos[1];
    }
    return [
      bounds.left + bounds.width * pos[0] / 8 + bounds.width / 16,
      bounds.top + bounds.height * (7 - pos[1]) / 8 + bounds.height / 16
    ];
  }

  // node_modules/chessground/dist/premove.js
  var diff = (a, b) => Math.abs(a - b);
  var pawn = (color) => (x1, y1, x2, y2) => diff(x1, x2) < 2 && (color === "white" ? (
    // allow 2 squares from first two ranks, for horde
    y2 === y1 + 1 || y1 <= 1 && y2 === y1 + 2 && x1 === x2
  ) : y2 === y1 - 1 || y1 >= 6 && y2 === y1 - 2 && x1 === x2);
  var knight = (x1, y1, x2, y2) => {
    const xd = diff(x1, x2);
    const yd = diff(y1, y2);
    return xd === 1 && yd === 2 || xd === 2 && yd === 1;
  };
  var bishop = (x1, y1, x2, y2) => {
    return diff(x1, x2) === diff(y1, y2);
  };
  var rook = (x1, y1, x2, y2) => {
    return x1 === x2 || y1 === y2;
  };
  var queen = (x1, y1, x2, y2) => {
    return bishop(x1, y1, x2, y2) || rook(x1, y1, x2, y2);
  };
  var king = (color, rookFiles, canCastle) => (x1, y1, x2, y2) => diff(x1, x2) < 2 && diff(y1, y2) < 2 || canCastle && y1 === y2 && y1 === (color === "white" ? 0 : 7) && (x1 === 4 && (x2 === 2 && rookFiles.includes(0) || x2 === 6 && rookFiles.includes(7)) || rookFiles.includes(x2));
  function rookFilesOf(pieces, color) {
    const backrank = color === "white" ? "1" : "8";
    const files2 = [];
    for (const [key, piece] of pieces) {
      if (key[1] === backrank && piece.color === color && piece.role === "rook") {
        files2.push(key2pos(key)[0]);
      }
    }
    return files2;
  }
  function premove(pieces, key, canCastle) {
    const piece = pieces.get(key);
    if (!piece)
      return [];
    const pos = key2pos(key), r = piece.role, mobility = r === "pawn" ? pawn(piece.color) : r === "knight" ? knight : r === "bishop" ? bishop : r === "rook" ? rook : r === "queen" ? queen : king(piece.color, rookFilesOf(pieces, piece.color), canCastle);
    return allPos.filter((pos2) => (pos[0] !== pos2[0] || pos[1] !== pos2[1]) && mobility(pos[0], pos[1], pos2[0], pos2[1])).map(pos2key);
  }

  // node_modules/chessground/dist/board.js
  function callUserFunction(f, ...args) {
    if (f)
      setTimeout(() => f(...args), 1);
  }
  function toggleOrientation(state) {
    state.orientation = opposite(state.orientation);
    state.animation.current = state.draggable.current = state.selected = void 0;
  }
  function setPieces(state, pieces) {
    for (const [key, piece] of pieces) {
      if (piece)
        state.pieces.set(key, piece);
      else
        state.pieces.delete(key);
    }
  }
  function setCheck(state, color) {
    state.check = void 0;
    if (color === true)
      color = state.turnColor;
    if (color)
      for (const [k, p] of state.pieces) {
        if (p.role === "king" && p.color === color) {
          state.check = k;
        }
      }
  }
  function setPremove(state, orig, dest, meta) {
    unsetPredrop(state);
    state.premovable.current = [orig, dest];
    callUserFunction(state.premovable.events.set, orig, dest, meta);
  }
  function unsetPremove(state) {
    if (state.premovable.current) {
      state.premovable.current = void 0;
      callUserFunction(state.premovable.events.unset);
    }
  }
  function setPredrop(state, role, key) {
    unsetPremove(state);
    state.predroppable.current = { role, key };
    callUserFunction(state.predroppable.events.set, role, key);
  }
  function unsetPredrop(state) {
    const pd = state.predroppable;
    if (pd.current) {
      pd.current = void 0;
      callUserFunction(pd.events.unset);
    }
  }
  function tryAutoCastle(state, orig, dest) {
    if (!state.autoCastle)
      return false;
    const king2 = state.pieces.get(orig);
    if (!king2 || king2.role !== "king")
      return false;
    const origPos = key2pos(orig);
    const destPos = key2pos(dest);
    if (origPos[1] !== 0 && origPos[1] !== 7 || origPos[1] !== destPos[1])
      return false;
    if (origPos[0] === 4 && !state.pieces.has(dest)) {
      if (destPos[0] === 6)
        dest = pos2key([7, destPos[1]]);
      else if (destPos[0] === 2)
        dest = pos2key([0, destPos[1]]);
    }
    const rook2 = state.pieces.get(dest);
    if (!rook2 || rook2.color !== king2.color || rook2.role !== "rook")
      return false;
    state.pieces.delete(orig);
    state.pieces.delete(dest);
    if (origPos[0] < destPos[0]) {
      state.pieces.set(pos2key([6, destPos[1]]), king2);
      state.pieces.set(pos2key([5, destPos[1]]), rook2);
    } else {
      state.pieces.set(pos2key([2, destPos[1]]), king2);
      state.pieces.set(pos2key([3, destPos[1]]), rook2);
    }
    return true;
  }
  function baseMove(state, orig, dest) {
    const origPiece = state.pieces.get(orig), destPiece = state.pieces.get(dest);
    if (orig === dest || !origPiece)
      return false;
    const captured = destPiece && destPiece.color !== origPiece.color ? destPiece : void 0;
    if (dest === state.selected)
      unselect(state);
    callUserFunction(state.events.move, orig, dest, captured);
    if (!tryAutoCastle(state, orig, dest)) {
      state.pieces.set(dest, origPiece);
      state.pieces.delete(orig);
    }
    state.lastMove = [orig, dest];
    state.check = void 0;
    callUserFunction(state.events.change);
    return captured || true;
  }
  function baseNewPiece(state, piece, key, force) {
    if (state.pieces.has(key)) {
      if (force)
        state.pieces.delete(key);
      else
        return false;
    }
    callUserFunction(state.events.dropNewPiece, piece, key);
    state.pieces.set(key, piece);
    state.lastMove = [key];
    state.check = void 0;
    callUserFunction(state.events.change);
    state.movable.dests = void 0;
    state.turnColor = opposite(state.turnColor);
    return true;
  }
  function baseUserMove(state, orig, dest) {
    const result = baseMove(state, orig, dest);
    if (result) {
      state.movable.dests = void 0;
      state.turnColor = opposite(state.turnColor);
      state.animation.current = void 0;
    }
    return result;
  }
  function userMove(state, orig, dest) {
    if (canMove(state, orig, dest)) {
      const result = baseUserMove(state, orig, dest);
      if (result) {
        const holdTime = state.hold.stop();
        unselect(state);
        const metadata = {
          premove: false,
          ctrlKey: state.stats.ctrlKey,
          holdTime
        };
        if (result !== true)
          metadata.captured = result;
        callUserFunction(state.movable.events.after, orig, dest, metadata);
        return true;
      }
    } else if (canPremove(state, orig, dest)) {
      setPremove(state, orig, dest, {
        ctrlKey: state.stats.ctrlKey
      });
      unselect(state);
      return true;
    }
    unselect(state);
    return false;
  }
  function dropNewPiece(state, orig, dest, force) {
    const piece = state.pieces.get(orig);
    if (piece && (canDrop(state, orig, dest) || force)) {
      state.pieces.delete(orig);
      baseNewPiece(state, piece, dest, force);
      callUserFunction(state.movable.events.afterNewPiece, piece.role, dest, {
        premove: false,
        predrop: false
      });
    } else if (piece && canPredrop(state, orig, dest)) {
      setPredrop(state, piece.role, dest);
    } else {
      unsetPremove(state);
      unsetPredrop(state);
    }
    state.pieces.delete(orig);
    unselect(state);
  }
  function selectSquare(state, key, force) {
    callUserFunction(state.events.select, key);
    if (state.selected) {
      if (state.selected === key && !state.draggable.enabled) {
        unselect(state);
        state.hold.cancel();
        return;
      } else if ((state.selectable.enabled || force) && state.selected !== key) {
        if (userMove(state, state.selected, key)) {
          state.stats.dragged = false;
          return;
        }
      }
    }
    if ((state.selectable.enabled || state.draggable.enabled) && (isMovable(state, key) || isPremovable(state, key))) {
      setSelected(state, key);
      state.hold.start();
    }
  }
  function setSelected(state, key) {
    state.selected = key;
    if (isPremovable(state, key)) {
      if (!state.premovable.customDests) {
        state.premovable.dests = premove(state.pieces, key, state.premovable.castle);
      }
    } else
      state.premovable.dests = void 0;
  }
  function unselect(state) {
    state.selected = void 0;
    state.premovable.dests = void 0;
    state.hold.cancel();
  }
  function isMovable(state, orig) {
    const piece = state.pieces.get(orig);
    return !!piece && (state.movable.color === "both" || state.movable.color === piece.color && state.turnColor === piece.color);
  }
  var canMove = (state, orig, dest) => {
    var _a, _b;
    return orig !== dest && isMovable(state, orig) && (state.movable.free || !!((_b = (_a = state.movable.dests) === null || _a === void 0 ? void 0 : _a.get(orig)) === null || _b === void 0 ? void 0 : _b.includes(dest)));
  };
  function canDrop(state, orig, dest) {
    const piece = state.pieces.get(orig);
    return !!piece && (orig === dest || !state.pieces.has(dest)) && (state.movable.color === "both" || state.movable.color === piece.color && state.turnColor === piece.color);
  }
  function isPremovable(state, orig) {
    const piece = state.pieces.get(orig);
    return !!piece && state.premovable.enabled && state.movable.color === piece.color && state.turnColor !== piece.color;
  }
  function canPremove(state, orig, dest) {
    var _a, _b;
    const validPremoves = (_b = (_a = state.premovable.customDests) === null || _a === void 0 ? void 0 : _a.get(orig)) !== null && _b !== void 0 ? _b : premove(state.pieces, orig, state.premovable.castle);
    return orig !== dest && isPremovable(state, orig) && validPremoves.includes(dest);
  }
  function canPredrop(state, orig, dest) {
    const piece = state.pieces.get(orig);
    const destPiece = state.pieces.get(dest);
    return !!piece && (!destPiece || destPiece.color !== state.movable.color) && state.predroppable.enabled && (piece.role !== "pawn" || dest[1] !== "1" && dest[1] !== "8") && state.movable.color === piece.color && state.turnColor !== piece.color;
  }
  function isDraggable(state, orig) {
    const piece = state.pieces.get(orig);
    return !!piece && state.draggable.enabled && (state.movable.color === "both" || state.movable.color === piece.color && (state.turnColor === piece.color || state.premovable.enabled));
  }
  function playPremove(state) {
    const move3 = state.premovable.current;
    if (!move3)
      return false;
    const orig = move3[0], dest = move3[1];
    let success = false;
    if (canMove(state, orig, dest)) {
      const result = baseUserMove(state, orig, dest);
      if (result) {
        const metadata = { premove: true };
        if (result !== true)
          metadata.captured = result;
        callUserFunction(state.movable.events.after, orig, dest, metadata);
        success = true;
      }
    }
    unsetPremove(state);
    return success;
  }
  function playPredrop(state, validate) {
    const drop2 = state.predroppable.current;
    let success = false;
    if (!drop2)
      return false;
    if (validate(drop2)) {
      const piece = {
        role: drop2.role,
        color: state.movable.color
      };
      if (baseNewPiece(state, piece, drop2.key)) {
        callUserFunction(state.movable.events.afterNewPiece, drop2.role, drop2.key, {
          premove: false,
          predrop: true
        });
        success = true;
      }
    }
    unsetPredrop(state);
    return success;
  }
  function cancelMove(state) {
    unsetPremove(state);
    unsetPredrop(state);
    unselect(state);
  }
  function stop(state) {
    state.movable.color = state.movable.dests = state.animation.current = void 0;
    cancelMove(state);
  }
  function getKeyAtDomPos(pos, asWhite, bounds) {
    let file2 = Math.floor(8 * (pos[0] - bounds.left) / bounds.width);
    if (!asWhite)
      file2 = 7 - file2;
    let rank2 = 7 - Math.floor(8 * (pos[1] - bounds.top) / bounds.height);
    if (!asWhite)
      rank2 = 7 - rank2;
    return file2 >= 0 && file2 < 8 && rank2 >= 0 && rank2 < 8 ? pos2key([file2, rank2]) : void 0;
  }
  function getSnappedKeyAtDomPos(orig, pos, asWhite, bounds) {
    const origPos = key2pos(orig);
    const validSnapPos = allPos.filter((pos2) => queen(origPos[0], origPos[1], pos2[0], pos2[1]) || knight(origPos[0], origPos[1], pos2[0], pos2[1]));
    const validSnapCenters = validSnapPos.map((pos2) => computeSquareCenter(pos2key(pos2), asWhite, bounds));
    const validSnapDistances = validSnapCenters.map((pos2) => distanceSq(pos, pos2));
    const [, closestSnapIndex] = validSnapDistances.reduce((a, b, index) => a[0] < b ? a : [b, index], [validSnapDistances[0], 0]);
    return pos2key(validSnapPos[closestSnapIndex]);
  }
  var whitePov = (s) => s.orientation === "white";

  // node_modules/chessground/dist/fen.js
  var initial = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
  var roles = {
    p: "pawn",
    r: "rook",
    n: "knight",
    b: "bishop",
    q: "queen",
    k: "king"
  };
  var letters = {
    pawn: "p",
    rook: "r",
    knight: "n",
    bishop: "b",
    queen: "q",
    king: "k"
  };
  function read(fen) {
    if (fen === "start")
      fen = initial;
    const pieces = /* @__PURE__ */ new Map();
    let row = 7, col = 0;
    for (const c of fen) {
      switch (c) {
        case " ":
        case "[":
          return pieces;
        case "/":
          --row;
          if (row < 0)
            return pieces;
          col = 0;
          break;
        case "~": {
          const piece = pieces.get(pos2key([col - 1, row]));
          if (piece)
            piece.promoted = true;
          break;
        }
        default: {
          const nb = c.charCodeAt(0);
          if (nb < 57)
            col += nb - 48;
          else {
            const role = c.toLowerCase();
            pieces.set(pos2key([col, row]), {
              role: roles[role],
              color: c === role ? "black" : "white"
            });
            ++col;
          }
        }
      }
    }
    return pieces;
  }
  function write(pieces) {
    return invRanks.map((y) => files.map((x) => {
      const piece = pieces.get(x + y);
      if (piece) {
        let p = letters[piece.role];
        if (piece.color === "white")
          p = p.toUpperCase();
        if (piece.promoted)
          p += "~";
        return p;
      } else
        return "1";
    }).join("")).join("/").replace(/1{2,}/g, (s) => s.length.toString());
  }

  // node_modules/chessground/dist/config.js
  function applyAnimation(state, config) {
    if (config.animation) {
      deepMerge(state.animation, config.animation);
      if ((state.animation.duration || 0) < 70)
        state.animation.enabled = false;
    }
  }
  function configure(state, config) {
    var _a, _b, _c;
    if ((_a = config.movable) === null || _a === void 0 ? void 0 : _a.dests)
      state.movable.dests = void 0;
    if ((_b = config.drawable) === null || _b === void 0 ? void 0 : _b.autoShapes)
      state.drawable.autoShapes = [];
    deepMerge(state, config);
    if (config.fen) {
      state.pieces = read(config.fen);
      state.drawable.shapes = ((_c = config.drawable) === null || _c === void 0 ? void 0 : _c.shapes) || [];
    }
    if ("check" in config)
      setCheck(state, config.check || false);
    if ("lastMove" in config && !config.lastMove)
      state.lastMove = void 0;
    else if (config.lastMove)
      state.lastMove = config.lastMove;
    if (state.selected)
      setSelected(state, state.selected);
    applyAnimation(state, config);
    if (!state.movable.rookCastle && state.movable.dests) {
      const rank2 = state.movable.color === "white" ? "1" : "8", kingStartPos = "e" + rank2, dests = state.movable.dests.get(kingStartPos), king2 = state.pieces.get(kingStartPos);
      if (!dests || !king2 || king2.role !== "king")
        return;
      state.movable.dests.set(kingStartPos, dests.filter((d) => !(d === "a" + rank2 && dests.includes("c" + rank2)) && !(d === "h" + rank2 && dests.includes("g" + rank2))));
    }
  }
  function deepMerge(base, extend) {
    for (const key in extend) {
      if (key === "__proto__" || key === "constructor" || !Object.prototype.hasOwnProperty.call(extend, key))
        continue;
      if (Object.prototype.hasOwnProperty.call(base, key) && isPlainObject(base[key]) && isPlainObject(extend[key]))
        deepMerge(base[key], extend[key]);
      else
        base[key] = extend[key];
    }
  }
  function isPlainObject(o) {
    if (typeof o !== "object" || o === null)
      return false;
    const proto = Object.getPrototypeOf(o);
    return proto === Object.prototype || proto === null;
  }

  // node_modules/chessground/dist/anim.js
  var anim = (mutation, state) => state.animation.enabled ? animate(mutation, state) : render(mutation, state);
  function render(mutation, state) {
    const result = mutation(state);
    state.dom.redraw();
    return result;
  }
  var makePiece = (key, piece) => ({
    key,
    pos: key2pos(key),
    piece
  });
  var closer = (piece, pieces) => pieces.sort((p1, p2) => distanceSq(piece.pos, p1.pos) - distanceSq(piece.pos, p2.pos))[0];
  function computePlan(prevPieces, current2) {
    const anims = /* @__PURE__ */ new Map(), animedOrigs = [], fadings = /* @__PURE__ */ new Map(), missings = [], news = [], prePieces = /* @__PURE__ */ new Map();
    let curP, preP, vector;
    for (const [k, p] of prevPieces) {
      prePieces.set(k, makePiece(k, p));
    }
    for (const key of allKeys) {
      curP = current2.pieces.get(key);
      preP = prePieces.get(key);
      if (curP) {
        if (preP) {
          if (!samePiece(curP, preP.piece)) {
            missings.push(preP);
            news.push(makePiece(key, curP));
          }
        } else
          news.push(makePiece(key, curP));
      } else if (preP)
        missings.push(preP);
    }
    for (const newP of news) {
      preP = closer(newP, missings.filter((p) => samePiece(newP.piece, p.piece)));
      if (preP) {
        vector = [preP.pos[0] - newP.pos[0], preP.pos[1] - newP.pos[1]];
        anims.set(newP.key, vector.concat(vector));
        animedOrigs.push(preP.key);
      }
    }
    for (const p of missings) {
      if (!animedOrigs.includes(p.key))
        fadings.set(p.key, p.piece);
    }
    return {
      anims,
      fadings
    };
  }
  function step(state, now) {
    const cur = state.animation.current;
    if (cur === void 0) {
      if (!state.dom.destroyed)
        state.dom.redrawNow();
      return;
    }
    const rest = 1 - (now - cur.start) * cur.frequency;
    if (rest <= 0) {
      state.animation.current = void 0;
      state.dom.redrawNow();
    } else {
      const ease = easing(rest);
      for (const cfg of cur.plan.anims.values()) {
        cfg[2] = cfg[0] * ease;
        cfg[3] = cfg[1] * ease;
      }
      state.dom.redrawNow(true);
      requestAnimationFrame((now2 = performance.now()) => step(state, now2));
    }
  }
  function animate(mutation, state) {
    const prevPieces = new Map(state.pieces);
    const result = mutation(state);
    const plan = computePlan(prevPieces, state);
    if (plan.anims.size || plan.fadings.size) {
      const alreadyRunning = state.animation.current && state.animation.current.start;
      state.animation.current = {
        start: performance.now(),
        frequency: 1 / state.animation.duration,
        plan
      };
      if (!alreadyRunning)
        step(state, performance.now());
    } else {
      state.dom.redraw();
    }
    return result;
  }
  var easing = (t) => t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1;

  // node_modules/chessground/dist/draw.js
  var brushes = ["green", "red", "blue", "yellow"];
  function start(state, e) {
    if (e.touches && e.touches.length > 1)
      return;
    e.stopPropagation();
    e.preventDefault();
    e.ctrlKey ? unselect(state) : cancelMove(state);
    const pos = eventPosition(e), orig = getKeyAtDomPos(pos, whitePov(state), state.dom.bounds());
    if (!orig)
      return;
    state.drawable.current = {
      orig,
      pos,
      brush: eventBrush(e),
      snapToValidMove: state.drawable.defaultSnapToValidMove
    };
    processDraw(state);
  }
  function processDraw(state) {
    requestAnimationFrame(() => {
      const cur = state.drawable.current;
      if (cur) {
        const keyAtDomPos = getKeyAtDomPos(cur.pos, whitePov(state), state.dom.bounds());
        if (!keyAtDomPos) {
          cur.snapToValidMove = false;
        }
        const mouseSq = cur.snapToValidMove ? getSnappedKeyAtDomPos(cur.orig, cur.pos, whitePov(state), state.dom.bounds()) : keyAtDomPos;
        if (mouseSq !== cur.mouseSq) {
          cur.mouseSq = mouseSq;
          cur.dest = mouseSq !== cur.orig ? mouseSq : void 0;
          state.dom.redrawNow();
        }
        processDraw(state);
      }
    });
  }
  function move(state, e) {
    if (state.drawable.current)
      state.drawable.current.pos = eventPosition(e);
  }
  function end(state) {
    const cur = state.drawable.current;
    if (cur) {
      if (cur.mouseSq)
        addShape(state.drawable, cur);
      cancel(state);
    }
  }
  function cancel(state) {
    if (state.drawable.current) {
      state.drawable.current = void 0;
      state.dom.redraw();
    }
  }
  function clear(state) {
    if (state.drawable.shapes.length) {
      state.drawable.shapes = [];
      state.dom.redraw();
      onChange(state.drawable);
    }
  }
  function eventBrush(e) {
    var _a;
    const modA = (e.shiftKey || e.ctrlKey) && isRightButton(e);
    const modB = e.altKey || e.metaKey || ((_a = e.getModifierState) === null || _a === void 0 ? void 0 : _a.call(e, "AltGraph"));
    return brushes[(modA ? 1 : 0) + (modB ? 2 : 0)];
  }
  function addShape(drawable, cur) {
    const sameShape = (s) => s.orig === cur.orig && s.dest === cur.dest;
    const similar = drawable.shapes.find(sameShape);
    if (similar)
      drawable.shapes = drawable.shapes.filter((s) => !sameShape(s));
    if (!similar || similar.brush !== cur.brush)
      drawable.shapes.push({
        orig: cur.orig,
        dest: cur.dest,
        brush: cur.brush
      });
    onChange(drawable);
  }
  function onChange(drawable) {
    if (drawable.onChange)
      drawable.onChange(drawable.shapes);
  }

  // node_modules/chessground/dist/drag.js
  function start2(s, e) {
    if (!(s.trustAllEvents || e.isTrusted))
      return;
    if (e.buttons !== void 0 && e.buttons > 1)
      return;
    if (e.touches && e.touches.length > 1)
      return;
    const bounds = s.dom.bounds(), position = eventPosition(e), orig = getKeyAtDomPos(position, whitePov(s), bounds);
    if (!orig)
      return;
    const piece = s.pieces.get(orig);
    const previouslySelected = s.selected;
    if (!previouslySelected && s.drawable.enabled && (s.drawable.eraseOnClick || !piece || piece.color !== s.turnColor))
      clear(s);
    if (e.cancelable !== false && (!e.touches || s.blockTouchScroll || piece || previouslySelected || pieceCloseTo(s, position)))
      e.preventDefault();
    else if (e.touches)
      return;
    const hadPremove = !!s.premovable.current;
    const hadPredrop = !!s.predroppable.current;
    s.stats.ctrlKey = e.ctrlKey;
    if (s.selected && canMove(s, s.selected, orig)) {
      anim((state) => selectSquare(state, orig), s);
    } else {
      selectSquare(s, orig);
    }
    const stillSelected = s.selected === orig;
    const element = pieceElementByKey(s, orig);
    if (piece && element && stillSelected && isDraggable(s, orig)) {
      s.draggable.current = {
        orig,
        piece,
        origPos: position,
        pos: position,
        started: s.draggable.autoDistance && s.stats.dragged,
        element,
        previouslySelected,
        originTarget: e.target,
        keyHasChanged: false
      };
      element.cgDragging = true;
      element.classList.add("dragging");
      const ghost = s.dom.elements.ghost;
      if (ghost) {
        ghost.className = `ghost ${piece.color} ${piece.role}`;
        translate(ghost, posToTranslate(bounds)(key2pos(orig), whitePov(s)));
        setVisible(ghost, true);
      }
      processDrag(s);
    } else {
      if (hadPremove)
        unsetPremove(s);
      if (hadPredrop)
        unsetPredrop(s);
    }
    s.dom.redraw();
  }
  function pieceCloseTo(s, pos) {
    const asWhite = whitePov(s), bounds = s.dom.bounds(), radiusSq = Math.pow(bounds.width / 8, 2);
    for (const key of s.pieces.keys()) {
      const center = computeSquareCenter(key, asWhite, bounds);
      if (distanceSq(center, pos) <= radiusSq)
        return true;
    }
    return false;
  }
  function dragNewPiece(s, piece, e, force) {
    const key = "a0";
    s.pieces.set(key, piece);
    s.dom.redraw();
    const position = eventPosition(e);
    s.draggable.current = {
      orig: key,
      piece,
      origPos: position,
      pos: position,
      started: true,
      element: () => pieceElementByKey(s, key),
      originTarget: e.target,
      newPiece: true,
      force: !!force,
      keyHasChanged: false
    };
    processDrag(s);
  }
  function processDrag(s) {
    requestAnimationFrame(() => {
      var _a;
      const cur = s.draggable.current;
      if (!cur)
        return;
      if ((_a = s.animation.current) === null || _a === void 0 ? void 0 : _a.plan.anims.has(cur.orig))
        s.animation.current = void 0;
      const origPiece = s.pieces.get(cur.orig);
      if (!origPiece || !samePiece(origPiece, cur.piece))
        cancel2(s);
      else {
        if (!cur.started && distanceSq(cur.pos, cur.origPos) >= Math.pow(s.draggable.distance, 2))
          cur.started = true;
        if (cur.started) {
          if (typeof cur.element === "function") {
            const found = cur.element();
            if (!found)
              return;
            found.cgDragging = true;
            found.classList.add("dragging");
            cur.element = found;
          }
          const bounds = s.dom.bounds();
          translate(cur.element, [
            cur.pos[0] - bounds.left - bounds.width / 16,
            cur.pos[1] - bounds.top - bounds.height / 16
          ]);
          cur.keyHasChanged || (cur.keyHasChanged = cur.orig !== getKeyAtDomPos(cur.pos, whitePov(s), bounds));
        }
      }
      processDrag(s);
    });
  }
  function move2(s, e) {
    if (s.draggable.current && (!e.touches || e.touches.length < 2)) {
      s.draggable.current.pos = eventPosition(e);
    }
  }
  function end2(s, e) {
    const cur = s.draggable.current;
    if (!cur)
      return;
    if (e.type === "touchend" && e.cancelable !== false)
      e.preventDefault();
    if (e.type === "touchend" && cur.originTarget !== e.target && !cur.newPiece) {
      s.draggable.current = void 0;
      return;
    }
    unsetPremove(s);
    unsetPredrop(s);
    const eventPos = eventPosition(e) || cur.pos;
    const dest = getKeyAtDomPos(eventPos, whitePov(s), s.dom.bounds());
    if (dest && cur.started && cur.orig !== dest) {
      if (cur.newPiece)
        dropNewPiece(s, cur.orig, dest, cur.force);
      else {
        s.stats.ctrlKey = e.ctrlKey;
        if (userMove(s, cur.orig, dest))
          s.stats.dragged = true;
      }
    } else if (cur.newPiece) {
      s.pieces.delete(cur.orig);
    } else if (s.draggable.deleteOnDropOff && !dest) {
      s.pieces.delete(cur.orig);
      callUserFunction(s.events.change);
    }
    if ((cur.orig === cur.previouslySelected || cur.keyHasChanged) && (cur.orig === dest || !dest))
      unselect(s);
    else if (!s.selectable.enabled)
      unselect(s);
    removeDragElements(s);
    s.draggable.current = void 0;
    s.dom.redraw();
  }
  function cancel2(s) {
    const cur = s.draggable.current;
    if (cur) {
      if (cur.newPiece)
        s.pieces.delete(cur.orig);
      s.draggable.current = void 0;
      unselect(s);
      removeDragElements(s);
      s.dom.redraw();
    }
  }
  function removeDragElements(s) {
    const e = s.dom.elements;
    if (e.ghost)
      setVisible(e.ghost, false);
  }
  function pieceElementByKey(s, key) {
    let el = s.dom.elements.board.firstChild;
    while (el) {
      if (el.cgKey === key && el.tagName === "PIECE")
        return el;
      el = el.nextSibling;
    }
    return;
  }

  // node_modules/chessground/dist/explosion.js
  function explosion(state, keys) {
    state.exploding = { stage: 1, keys };
    state.dom.redraw();
    setTimeout(() => {
      setStage(state, 2);
      setTimeout(() => setStage(state, void 0), 120);
    }, 120);
  }
  function setStage(state, stage) {
    if (state.exploding) {
      if (stage)
        state.exploding.stage = stage;
      else
        state.exploding = void 0;
      state.dom.redraw();
    }
  }

  // node_modules/chessground/dist/api.js
  function start3(state, redrawAll) {
    function toggleOrientation2() {
      toggleOrientation(state);
      redrawAll();
    }
    return {
      set(config) {
        if (config.orientation && config.orientation !== state.orientation)
          toggleOrientation2();
        applyAnimation(state, config);
        (config.fen ? anim : render)((state2) => configure(state2, config), state);
      },
      state,
      getFen: () => write(state.pieces),
      toggleOrientation: toggleOrientation2,
      setPieces(pieces) {
        anim((state2) => setPieces(state2, pieces), state);
      },
      selectSquare(key, force) {
        if (key)
          anim((state2) => selectSquare(state2, key, force), state);
        else if (state.selected) {
          unselect(state);
          state.dom.redraw();
        }
      },
      move(orig, dest) {
        anim((state2) => baseMove(state2, orig, dest), state);
      },
      newPiece(piece, key) {
        anim((state2) => baseNewPiece(state2, piece, key), state);
      },
      playPremove() {
        if (state.premovable.current) {
          if (anim(playPremove, state))
            return true;
          state.dom.redraw();
        }
        return false;
      },
      playPredrop(validate) {
        if (state.predroppable.current) {
          const result = playPredrop(state, validate);
          state.dom.redraw();
          return result;
        }
        return false;
      },
      cancelPremove() {
        render(unsetPremove, state);
      },
      cancelPredrop() {
        render(unsetPredrop, state);
      },
      cancelMove() {
        render((state2) => {
          cancelMove(state2);
          cancel2(state2);
        }, state);
      },
      stop() {
        render((state2) => {
          stop(state2);
          cancel2(state2);
        }, state);
      },
      explode(keys) {
        explosion(state, keys);
      },
      setAutoShapes(shapes) {
        render((state2) => state2.drawable.autoShapes = shapes, state);
      },
      setShapes(shapes) {
        render((state2) => state2.drawable.shapes = shapes, state);
      },
      getKeyAtDomPos(pos) {
        return getKeyAtDomPos(pos, whitePov(state), state.dom.bounds());
      },
      redrawAll,
      dragNewPiece(piece, event, force) {
        dragNewPiece(state, piece, event, force);
      },
      destroy() {
        stop(state);
        state.dom.unbind && state.dom.unbind();
        state.dom.destroyed = true;
      }
    };
  }

  // node_modules/chessground/dist/state.js
  function defaults() {
    return {
      pieces: read(initial),
      orientation: "white",
      turnColor: "white",
      coordinates: true,
      coordinatesOnSquares: false,
      ranksPosition: "right",
      autoCastle: true,
      viewOnly: false,
      disableContextMenu: false,
      addPieceZIndex: false,
      blockTouchScroll: false,
      pieceKey: false,
      trustAllEvents: false,
      highlight: {
        lastMove: true,
        check: true
      },
      animation: {
        enabled: true,
        duration: 200
      },
      movable: {
        free: true,
        color: "both",
        showDests: true,
        events: {},
        rookCastle: true
      },
      premovable: {
        enabled: true,
        showDests: true,
        castle: true,
        events: {}
      },
      predroppable: {
        enabled: false,
        events: {}
      },
      draggable: {
        enabled: true,
        distance: 3,
        autoDistance: true,
        showGhost: true,
        deleteOnDropOff: false
      },
      dropmode: {
        active: false
      },
      selectable: {
        enabled: true
      },
      stats: {
        // on touchscreen, default to "tap-tap" moves
        // instead of drag
        dragged: !("ontouchstart" in window)
      },
      events: {},
      drawable: {
        enabled: true,
        // can draw
        visible: true,
        // can view
        defaultSnapToValidMove: true,
        eraseOnClick: true,
        shapes: [],
        autoShapes: [],
        brushes: {
          green: { key: "g", color: "#15781B", opacity: 1, lineWidth: 10 },
          red: { key: "r", color: "#882020", opacity: 1, lineWidth: 10 },
          blue: { key: "b", color: "#003088", opacity: 1, lineWidth: 10 },
          yellow: { key: "y", color: "#e68f00", opacity: 1, lineWidth: 10 },
          paleBlue: { key: "pb", color: "#003088", opacity: 0.4, lineWidth: 15 },
          paleGreen: { key: "pg", color: "#15781B", opacity: 0.4, lineWidth: 15 },
          paleRed: { key: "pr", color: "#882020", opacity: 0.4, lineWidth: 15 },
          paleGrey: {
            key: "pgr",
            color: "#4a4a4a",
            opacity: 0.35,
            lineWidth: 15
          },
          purple: { key: "purple", color: "#68217a", opacity: 0.65, lineWidth: 10 },
          pink: { key: "pink", color: "#ee2080", opacity: 0.5, lineWidth: 10 },
          white: { key: "white", color: "white", opacity: 1, lineWidth: 10 }
        },
        prevSvgHash: ""
      },
      hold: timer()
    };
  }

  // node_modules/chessground/dist/svg.js
  var hilites = {
    hilitePrimary: { key: "hilitePrimary", color: "#3291ff", opacity: 1, lineWidth: 1 },
    hiliteWhite: { key: "hiliteWhite", color: "#ffffff", opacity: 1, lineWidth: 1 }
  };
  function createDefs() {
    const defs = createElement("defs");
    const filter = setAttributes(createElement("filter"), { id: "cg-filter-blur" });
    filter.appendChild(setAttributes(createElement("feGaussianBlur"), { stdDeviation: "0.019" }));
    defs.appendChild(filter);
    return defs;
  }
  function renderSvg(state, shapesEl, customsEl) {
    var _a;
    const d = state.drawable, curD = d.current, cur = curD && curD.mouseSq ? curD : void 0, dests = /* @__PURE__ */ new Map(), bounds = state.dom.bounds(), nonPieceAutoShapes = d.autoShapes.filter((autoShape) => !autoShape.piece);
    for (const s of d.shapes.concat(nonPieceAutoShapes).concat(cur ? [cur] : [])) {
      if (!s.dest)
        continue;
      const sources = (_a = dests.get(s.dest)) !== null && _a !== void 0 ? _a : /* @__PURE__ */ new Set(), from = pos2user(orient(key2pos(s.orig), state.orientation), bounds), to = pos2user(orient(key2pos(s.dest), state.orientation), bounds);
      sources.add(moveAngle(from, to));
      dests.set(s.dest, sources);
    }
    const shapes = d.shapes.concat(nonPieceAutoShapes).map((s) => {
      return {
        shape: s,
        current: false,
        hash: shapeHash(s, isShort(s.dest, dests), false, bounds)
      };
    });
    if (cur)
      shapes.push({
        shape: cur,
        current: true,
        hash: shapeHash(cur, isShort(cur.dest, dests), true, bounds)
      });
    const fullHash = shapes.map((sc) => sc.hash).join(";");
    if (fullHash === state.drawable.prevSvgHash)
      return;
    state.drawable.prevSvgHash = fullHash;
    const defsEl = shapesEl.querySelector("defs");
    syncDefs(d, shapes, defsEl);
    syncShapes(shapes, shapesEl.querySelector("g"), customsEl.querySelector("g"), (s) => renderShape(state, s, d.brushes, dests, bounds));
  }
  function syncDefs(d, shapes, defsEl) {
    var _a;
    const brushes2 = /* @__PURE__ */ new Map();
    let brush;
    for (const s of shapes.filter((s2) => s2.shape.dest && s2.shape.brush)) {
      brush = makeCustomBrush(d.brushes[s.shape.brush], s.shape.modifiers);
      if ((_a = s.shape.modifiers) === null || _a === void 0 ? void 0 : _a.hilite)
        brushes2.set(hilite(brush).key, hilite(brush));
      brushes2.set(brush.key, brush);
    }
    const keysInDom = /* @__PURE__ */ new Set();
    let el = defsEl.firstElementChild;
    while (el) {
      keysInDom.add(el.getAttribute("cgKey"));
      el = el.nextElementSibling;
    }
    for (const [key, brush2] of brushes2.entries()) {
      if (!keysInDom.has(key))
        defsEl.appendChild(renderMarker(brush2));
    }
  }
  function syncShapes(syncables, shapes, customs, renderShape3) {
    const hashesInDom = /* @__PURE__ */ new Map();
    for (const sc of syncables)
      hashesInDom.set(sc.hash, false);
    for (const root of [shapes, customs]) {
      const toRemove = [];
      let el = root.firstElementChild, elHash;
      while (el) {
        elHash = el.getAttribute("cgHash");
        if (hashesInDom.has(elHash))
          hashesInDom.set(elHash, true);
        else
          toRemove.push(el);
        el = el.nextElementSibling;
      }
      for (const el2 of toRemove)
        root.removeChild(el2);
    }
    for (const sc of syncables.filter((s) => !hashesInDom.get(s.hash))) {
      for (const svg of renderShape3(sc)) {
        if (svg.isCustom)
          customs.appendChild(svg.el);
        else
          shapes.appendChild(svg.el);
      }
    }
  }
  function shapeHash({ orig, dest, brush, piece, modifiers, customSvg, label }, shorten, current2, bounds) {
    var _a, _b;
    return [
      bounds.width,
      bounds.height,
      current2,
      orig,
      dest,
      brush,
      shorten && "-",
      piece && pieceHash(piece),
      modifiers && modifiersHash(modifiers),
      customSvg && `custom-${textHash(customSvg.html)},${(_b = (_a = customSvg.center) === null || _a === void 0 ? void 0 : _a[0]) !== null && _b !== void 0 ? _b : "o"}`,
      label && `label-${textHash(label.text)}`
    ].filter((x) => x).join(",");
  }
  function pieceHash(piece) {
    return [piece.color, piece.role, piece.scale].filter((x) => x).join(",");
  }
  function modifiersHash(m) {
    return [m.lineWidth, m.hilite && "*"].filter((x) => x).join(",");
  }
  function textHash(s) {
    let h2 = 0;
    for (let i = 0; i < s.length; i++) {
      h2 = (h2 << 5) - h2 + s.charCodeAt(i) >>> 0;
    }
    return h2.toString();
  }
  function renderShape(state, { shape, current: current2, hash: hash2 }, brushes2, dests, bounds) {
    var _a, _b;
    const from = pos2user(orient(key2pos(shape.orig), state.orientation), bounds), to = shape.dest ? pos2user(orient(key2pos(shape.dest), state.orientation), bounds) : from, brush = shape.brush && makeCustomBrush(brushes2[shape.brush], shape.modifiers), slots = dests.get(shape.dest), svgs = [];
    if (brush) {
      const el = setAttributes(createElement("g"), { cgHash: hash2 });
      svgs.push({ el });
      if (from[0] !== to[0] || from[1] !== to[1])
        el.appendChild(renderArrow(shape, brush, from, to, current2, isShort(shape.dest, dests)));
      else
        el.appendChild(renderCircle(brushes2[shape.brush], from, current2, bounds));
    }
    if (shape.label) {
      const label = shape.label;
      (_a = label.fill) !== null && _a !== void 0 ? _a : label.fill = shape.brush && brushes2[shape.brush].color;
      const corner = shape.brush ? void 0 : "tr";
      svgs.push({ el: renderLabel(label, hash2, from, to, slots, corner), isCustom: true });
    }
    if (shape.customSvg) {
      const on = (_b = shape.customSvg.center) !== null && _b !== void 0 ? _b : "orig";
      const [x, y] = on === "label" ? labelCoords(from, to, slots).map((c) => c - 0.5) : on === "dest" ? to : from;
      const el = setAttributes(createElement("g"), { transform: `translate(${x},${y})`, cgHash: hash2 });
      el.innerHTML = `<svg width="1" height="1" viewBox="0 0 100 100">${shape.customSvg.html}</svg>`;
      svgs.push({ el, isCustom: true });
    }
    return svgs;
  }
  function renderCircle(brush, at, current2, bounds) {
    const widths = circleWidth(), radius = (bounds.width + bounds.height) / (4 * Math.max(bounds.width, bounds.height));
    return setAttributes(createElement("circle"), {
      stroke: brush.color,
      "stroke-width": widths[current2 ? 0 : 1],
      fill: "none",
      opacity: opacity(brush, current2),
      cx: at[0],
      cy: at[1],
      r: radius - widths[1] / 2
    });
  }
  function hilite(brush) {
    return ["#ffffff", "#fff", "white"].includes(brush.color) ? hilites["hilitePrimary"] : hilites["hiliteWhite"];
  }
  function renderArrow(s, brush, from, to, current2, shorten) {
    var _a;
    function renderLine(isHilite) {
      var _a2;
      const m = arrowMargin(shorten && !current2), dx = to[0] - from[0], dy = to[1] - from[1], angle = Math.atan2(dy, dx), xo = Math.cos(angle) * m, yo = Math.sin(angle) * m;
      return setAttributes(createElement("line"), {
        stroke: isHilite ? hilite(brush).color : brush.color,
        "stroke-width": lineWidth(brush, current2) + (isHilite ? 0.04 : 0),
        "stroke-linecap": "round",
        "marker-end": `url(#arrowhead-${isHilite ? hilite(brush).key : brush.key})`,
        opacity: ((_a2 = s.modifiers) === null || _a2 === void 0 ? void 0 : _a2.hilite) ? 1 : opacity(brush, current2),
        x1: from[0],
        y1: from[1],
        x2: to[0] - xo,
        y2: to[1] - yo
      });
    }
    if (!((_a = s.modifiers) === null || _a === void 0 ? void 0 : _a.hilite))
      return renderLine(false);
    const g = createElement("g");
    const blurred = setAttributes(createElement("g"), { filter: "url(#cg-filter-blur)" });
    blurred.appendChild(filterBox(from, to));
    blurred.appendChild(renderLine(true));
    g.appendChild(blurred);
    g.appendChild(renderLine(false));
    return g;
  }
  function renderMarker(brush) {
    const marker = setAttributes(createElement("marker"), {
      id: "arrowhead-" + brush.key,
      orient: "auto",
      overflow: "visible",
      markerWidth: 4,
      markerHeight: 4,
      refX: brush.key.startsWith("hilite") ? 1.86 : 2.05,
      refY: 2
    });
    marker.appendChild(setAttributes(createElement("path"), {
      d: "M0,0 V4 L3,2 Z",
      fill: brush.color
    }));
    marker.setAttribute("cgKey", brush.key);
    return marker;
  }
  function renderLabel(label, hash2, from, to, slots, corner) {
    var _a;
    const labelSize = 0.4, fontSize = labelSize * 0.75 ** label.text.length, at = labelCoords(from, to, slots), cornerOff = corner === "tr" ? 0.4 : 0, g = setAttributes(createElement("g"), {
      transform: `translate(${at[0] + cornerOff},${at[1] - cornerOff})`,
      cgHash: hash2
    });
    g.appendChild(setAttributes(createElement("circle"), {
      r: labelSize / 2,
      "fill-opacity": corner ? 1 : 0.8,
      "stroke-opacity": corner ? 1 : 0.7,
      "stroke-width": 0.03,
      fill: (_a = label.fill) !== null && _a !== void 0 ? _a : "#666",
      stroke: "white"
    }));
    const labelEl = setAttributes(createElement("text"), {
      "font-size": fontSize,
      "font-family": "Noto Sans",
      "text-anchor": "middle",
      fill: "white",
      y: 0.13 * 0.75 ** label.text.length
    });
    labelEl.innerHTML = label.text;
    g.appendChild(labelEl);
    return g;
  }
  function orient(pos, color) {
    return color === "white" ? pos : [7 - pos[0], 7 - pos[1]];
  }
  function isShort(dest, dests) {
    return true === (dest && dests.has(dest) && dests.get(dest).size > 1);
  }
  function createElement(tagName) {
    return document.createElementNS("http://www.w3.org/2000/svg", tagName);
  }
  function setAttributes(el, attrs) {
    for (const key in attrs) {
      if (Object.prototype.hasOwnProperty.call(attrs, key))
        el.setAttribute(key, attrs[key]);
    }
    return el;
  }
  function makeCustomBrush(base, modifiers) {
    return !modifiers ? base : {
      color: base.color,
      opacity: Math.round(base.opacity * 10) / 10,
      lineWidth: Math.round(modifiers.lineWidth || base.lineWidth),
      key: [base.key, modifiers.lineWidth].filter((x) => x).join("")
    };
  }
  function circleWidth() {
    return [3 / 64, 4 / 64];
  }
  function lineWidth(brush, current2) {
    return (brush.lineWidth || 10) * (current2 ? 0.85 : 1) / 64;
  }
  function opacity(brush, current2) {
    return (brush.opacity || 1) * (current2 ? 0.9 : 1);
  }
  function arrowMargin(shorten) {
    return (shorten ? 20 : 10) / 64;
  }
  function pos2user(pos, bounds) {
    const xScale = Math.min(1, bounds.width / bounds.height);
    const yScale = Math.min(1, bounds.height / bounds.width);
    return [(pos[0] - 3.5) * xScale, (3.5 - pos[1]) * yScale];
  }
  function filterBox(from, to) {
    const box = {
      from: [Math.floor(Math.min(from[0], to[0])), Math.floor(Math.min(from[1], to[1]))],
      to: [Math.ceil(Math.max(from[0], to[0])), Math.ceil(Math.max(from[1], to[1]))]
    };
    return setAttributes(createElement("rect"), {
      x: box.from[0],
      y: box.from[1],
      width: box.to[0] - box.from[0],
      height: box.to[1] - box.from[1],
      fill: "none",
      stroke: "none"
    });
  }
  function moveAngle(from, to, asSlot = true) {
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]) + Math.PI;
    return asSlot ? (Math.round(angle * 8 / Math.PI) + 16) % 16 : angle;
  }
  function dist(from, to) {
    return Math.sqrt([from[0] - to[0], from[1] - to[1]].reduce((acc, x) => acc + x * x, 0));
  }
  function labelCoords(from, to, slots) {
    let mag = dist(from, to);
    const angle = moveAngle(from, to, false);
    if (slots) {
      mag -= 33 / 64;
      if (slots.size > 1) {
        mag -= 10 / 64;
        const slot = moveAngle(from, to);
        if (slots.has((slot + 1) % 16) || slots.has((slot + 15) % 16)) {
          if (slot & 1)
            mag -= 0.4;
        }
      }
    }
    return [from[0] - Math.cos(angle) * mag, from[1] - Math.sin(angle) * mag].map((c) => c + 0.5);
  }

  // node_modules/chessground/dist/wrap.js
  function renderWrap(element, s) {
    element.innerHTML = "";
    element.classList.add("cg-wrap");
    for (const c of colors)
      element.classList.toggle("orientation-" + c, s.orientation === c);
    element.classList.toggle("manipulable", !s.viewOnly);
    const container = createEl("cg-container");
    element.appendChild(container);
    const board = createEl("cg-board");
    container.appendChild(board);
    let svg;
    let customSvg;
    let autoPieces;
    if (s.drawable.visible) {
      svg = setAttributes(createElement("svg"), {
        class: "cg-shapes",
        viewBox: "-4 -4 8 8",
        preserveAspectRatio: "xMidYMid slice"
      });
      svg.appendChild(createDefs());
      svg.appendChild(createElement("g"));
      customSvg = setAttributes(createElement("svg"), {
        class: "cg-custom-svgs",
        viewBox: "-3.5 -3.5 8 8",
        preserveAspectRatio: "xMidYMid slice"
      });
      customSvg.appendChild(createElement("g"));
      autoPieces = createEl("cg-auto-pieces");
      container.appendChild(svg);
      container.appendChild(customSvg);
      container.appendChild(autoPieces);
    }
    if (s.coordinates) {
      const orientClass = s.orientation === "black" ? " black" : "";
      const ranksPositionClass = s.ranksPosition === "left" ? " left" : "";
      if (s.coordinatesOnSquares) {
        const rankN = s.orientation === "white" ? (i) => i + 1 : (i) => 8 - i;
        files.forEach((f, i) => container.appendChild(renderCoords(ranks.map((r) => f + r), "squares rank" + rankN(i) + orientClass + ranksPositionClass)));
      } else {
        container.appendChild(renderCoords(ranks, "ranks" + orientClass + ranksPositionClass));
        container.appendChild(renderCoords(files, "files" + orientClass));
      }
    }
    let ghost;
    if (s.draggable.enabled && s.draggable.showGhost) {
      ghost = createEl("piece", "ghost");
      setVisible(ghost, false);
      container.appendChild(ghost);
    }
    return {
      board,
      container,
      wrap: element,
      ghost,
      svg,
      customSvg,
      autoPieces
    };
  }
  function renderCoords(elems, className) {
    const el = createEl("coords", className);
    let f;
    for (const elem of elems) {
      f = createEl("coord");
      f.textContent = elem;
      el.appendChild(f);
    }
    return el;
  }

  // node_modules/chessground/dist/drop.js
  function drop(s, e) {
    if (!s.dropmode.active)
      return;
    unsetPremove(s);
    unsetPredrop(s);
    const piece = s.dropmode.piece;
    if (piece) {
      s.pieces.set("a0", piece);
      const position = eventPosition(e);
      const dest = position && getKeyAtDomPos(position, whitePov(s), s.dom.bounds());
      if (dest)
        dropNewPiece(s, "a0", dest);
    }
    s.dom.redraw();
  }

  // node_modules/chessground/dist/events.js
  function bindBoard(s, onResize) {
    const boardEl = s.dom.elements.board;
    if ("ResizeObserver" in window)
      new ResizeObserver(onResize).observe(s.dom.elements.wrap);
    if (s.disableContextMenu || s.drawable.enabled) {
      boardEl.addEventListener("contextmenu", (e) => e.preventDefault());
    }
    if (s.viewOnly)
      return;
    const onStart = startDragOrDraw(s);
    boardEl.addEventListener("touchstart", onStart, {
      passive: false
    });
    boardEl.addEventListener("mousedown", onStart, {
      passive: false
    });
  }
  function bindDocument(s, onResize) {
    const unbinds = [];
    if (!("ResizeObserver" in window))
      unbinds.push(unbindable(document.body, "chessground.resize", onResize));
    if (!s.viewOnly) {
      const onmove = dragOrDraw(s, move2, move);
      const onend = dragOrDraw(s, end2, end);
      for (const ev of ["touchmove", "mousemove"])
        unbinds.push(unbindable(document, ev, onmove));
      for (const ev of ["touchend", "mouseup"])
        unbinds.push(unbindable(document, ev, onend));
      const onScroll = () => s.dom.bounds.clear();
      unbinds.push(unbindable(document, "scroll", onScroll, { capture: true, passive: true }));
      unbinds.push(unbindable(window, "resize", onScroll, { passive: true }));
    }
    return () => unbinds.forEach((f) => f());
  }
  function unbindable(el, eventName, callback, options) {
    el.addEventListener(eventName, callback, options);
    return () => el.removeEventListener(eventName, callback, options);
  }
  var startDragOrDraw = (s) => (e) => {
    if (s.draggable.current)
      cancel2(s);
    else if (s.drawable.current)
      cancel(s);
    else if (e.shiftKey || isRightButton(e)) {
      if (s.drawable.enabled)
        start(s, e);
    } else if (!s.viewOnly) {
      if (s.dropmode.active)
        drop(s, e);
      else
        start2(s, e);
    }
  };
  var dragOrDraw = (s, withDrag, withDraw) => (e) => {
    if (s.drawable.current) {
      if (s.drawable.enabled)
        withDraw(s, e);
    } else if (!s.viewOnly)
      withDrag(s, e);
  };

  // node_modules/chessground/dist/render.js
  function render2(s) {
    const asWhite = whitePov(s), posToTranslate2 = posToTranslate(s.dom.bounds()), boardEl = s.dom.elements.board, pieces = s.pieces, curAnim = s.animation.current, anims = curAnim ? curAnim.plan.anims : /* @__PURE__ */ new Map(), fadings = curAnim ? curAnim.plan.fadings : /* @__PURE__ */ new Map(), curDrag = s.draggable.current, squares = computeSquareClasses(s), samePieces = /* @__PURE__ */ new Set(), sameSquares = /* @__PURE__ */ new Set(), movedPieces = /* @__PURE__ */ new Map(), movedSquares = /* @__PURE__ */ new Map();
    let k, el, pieceAtKey, elPieceName, anim2, fading, pMvdset, pMvd, sMvdset, sMvd;
    el = boardEl.firstChild;
    while (el) {
      k = el.cgKey;
      if (isPieceNode(el)) {
        pieceAtKey = pieces.get(k);
        anim2 = anims.get(k);
        fading = fadings.get(k);
        elPieceName = el.cgPiece;
        if (el.cgDragging && (!curDrag || curDrag.orig !== k)) {
          el.classList.remove("dragging");
          translate(el, posToTranslate2(key2pos(k), asWhite));
          el.cgDragging = false;
        }
        if (!fading && el.cgFading) {
          el.cgFading = false;
          el.classList.remove("fading");
        }
        if (pieceAtKey) {
          if (anim2 && el.cgAnimating && elPieceName === pieceNameOf(pieceAtKey)) {
            const pos = key2pos(k);
            pos[0] += anim2[2];
            pos[1] += anim2[3];
            el.classList.add("anim");
            translate(el, posToTranslate2(pos, asWhite));
          } else if (el.cgAnimating) {
            el.cgAnimating = false;
            el.classList.remove("anim");
            translate(el, posToTranslate2(key2pos(k), asWhite));
            if (s.addPieceZIndex)
              el.style.zIndex = posZIndex(key2pos(k), asWhite);
          }
          if (elPieceName === pieceNameOf(pieceAtKey) && (!fading || !el.cgFading)) {
            samePieces.add(k);
          } else {
            if (fading && elPieceName === pieceNameOf(fading)) {
              el.classList.add("fading");
              el.cgFading = true;
            } else {
              appendValue(movedPieces, elPieceName, el);
            }
          }
        } else {
          appendValue(movedPieces, elPieceName, el);
        }
      } else if (isSquareNode(el)) {
        const cn = el.className;
        if (squares.get(k) === cn)
          sameSquares.add(k);
        else
          appendValue(movedSquares, cn, el);
      }
      el = el.nextSibling;
    }
    for (const [sk, className] of squares) {
      if (!sameSquares.has(sk)) {
        sMvdset = movedSquares.get(className);
        sMvd = sMvdset && sMvdset.pop();
        const translation = posToTranslate2(key2pos(sk), asWhite);
        if (sMvd) {
          sMvd.cgKey = sk;
          translate(sMvd, translation);
        } else {
          const squareNode = createEl("square", className);
          squareNode.cgKey = sk;
          translate(squareNode, translation);
          boardEl.insertBefore(squareNode, boardEl.firstChild);
        }
      }
    }
    for (const [k2, p] of pieces) {
      anim2 = anims.get(k2);
      if (!samePieces.has(k2)) {
        pMvdset = movedPieces.get(pieceNameOf(p));
        pMvd = pMvdset && pMvdset.pop();
        if (pMvd) {
          pMvd.cgKey = k2;
          if (pMvd.cgFading) {
            pMvd.classList.remove("fading");
            pMvd.cgFading = false;
          }
          const pos = key2pos(k2);
          if (s.addPieceZIndex)
            pMvd.style.zIndex = posZIndex(pos, asWhite);
          if (anim2) {
            pMvd.cgAnimating = true;
            pMvd.classList.add("anim");
            pos[0] += anim2[2];
            pos[1] += anim2[3];
          }
          translate(pMvd, posToTranslate2(pos, asWhite));
        } else {
          const pieceName = pieceNameOf(p), pieceNode = createEl("piece", pieceName), pos = key2pos(k2);
          pieceNode.cgPiece = pieceName;
          pieceNode.cgKey = k2;
          if (anim2) {
            pieceNode.cgAnimating = true;
            pos[0] += anim2[2];
            pos[1] += anim2[3];
          }
          translate(pieceNode, posToTranslate2(pos, asWhite));
          if (s.addPieceZIndex)
            pieceNode.style.zIndex = posZIndex(pos, asWhite);
          boardEl.appendChild(pieceNode);
        }
      }
    }
    for (const nodes of movedPieces.values())
      removeNodes(s, nodes);
    for (const nodes of movedSquares.values())
      removeNodes(s, nodes);
  }
  function renderResized(s) {
    const asWhite = whitePov(s), posToTranslate2 = posToTranslate(s.dom.bounds());
    let el = s.dom.elements.board.firstChild;
    while (el) {
      if (isPieceNode(el) && !el.cgAnimating || isSquareNode(el)) {
        translate(el, posToTranslate2(key2pos(el.cgKey), asWhite));
      }
      el = el.nextSibling;
    }
  }
  function updateBounds(s) {
    var _a, _b;
    const bounds = s.dom.elements.wrap.getBoundingClientRect();
    const container = s.dom.elements.container;
    const ratio = bounds.height / bounds.width;
    const width = Math.floor(bounds.width * window.devicePixelRatio / 8) * 8 / window.devicePixelRatio;
    const height = width * ratio;
    container.style.width = width + "px";
    container.style.height = height + "px";
    s.dom.bounds.clear();
    (_a = s.addDimensionsCssVarsTo) === null || _a === void 0 ? void 0 : _a.style.setProperty("---cg-width", width + "px");
    (_b = s.addDimensionsCssVarsTo) === null || _b === void 0 ? void 0 : _b.style.setProperty("---cg-height", height + "px");
  }
  var isPieceNode = (el) => el.tagName === "PIECE";
  var isSquareNode = (el) => el.tagName === "SQUARE";
  function removeNodes(s, nodes) {
    for (const node2 of nodes)
      s.dom.elements.board.removeChild(node2);
  }
  function posZIndex(pos, asWhite) {
    const minZ = 3;
    const rank2 = pos[1];
    const z = asWhite ? minZ + 7 - rank2 : minZ + rank2;
    return `${z}`;
  }
  var pieceNameOf = (piece) => `${piece.color} ${piece.role}`;
  function computeSquareClasses(s) {
    var _a, _b, _c;
    const squares = /* @__PURE__ */ new Map();
    if (s.lastMove && s.highlight.lastMove)
      for (const k of s.lastMove) {
        addSquare(squares, k, "last-move");
      }
    if (s.check && s.highlight.check)
      addSquare(squares, s.check, "check");
    if (s.selected) {
      addSquare(squares, s.selected, "selected");
      if (s.movable.showDests) {
        const dests = (_a = s.movable.dests) === null || _a === void 0 ? void 0 : _a.get(s.selected);
        if (dests)
          for (const k of dests) {
            addSquare(squares, k, "move-dest" + (s.pieces.has(k) ? " oc" : ""));
          }
        const pDests = (_c = (_b = s.premovable.customDests) === null || _b === void 0 ? void 0 : _b.get(s.selected)) !== null && _c !== void 0 ? _c : s.premovable.dests;
        if (pDests)
          for (const k of pDests) {
            addSquare(squares, k, "premove-dest" + (s.pieces.has(k) ? " oc" : ""));
          }
      }
    }
    const premove2 = s.premovable.current;
    if (premove2)
      for (const k of premove2)
        addSquare(squares, k, "current-premove");
    else if (s.predroppable.current)
      addSquare(squares, s.predroppable.current.key, "current-premove");
    const o = s.exploding;
    if (o)
      for (const k of o.keys)
        addSquare(squares, k, "exploding" + o.stage);
    if (s.highlight.custom) {
      s.highlight.custom.forEach((v, k) => {
        addSquare(squares, k, v);
      });
    }
    return squares;
  }
  function addSquare(squares, key, klass) {
    const classes = squares.get(key);
    if (classes)
      squares.set(key, `${classes} ${klass}`);
    else
      squares.set(key, klass);
  }
  function appendValue(map, key, value) {
    const arr = map.get(key);
    if (arr)
      arr.push(value);
    else
      map.set(key, [value]);
  }

  // node_modules/chessground/dist/sync.js
  function syncShapes2(shapes, root, renderShape3) {
    const hashesInDom = /* @__PURE__ */ new Map(), toRemove = [];
    for (const sc of shapes)
      hashesInDom.set(sc.hash, false);
    let el = root.firstElementChild, elHash;
    while (el) {
      elHash = el.getAttribute("cgHash");
      if (hashesInDom.has(elHash))
        hashesInDom.set(elHash, true);
      else
        toRemove.push(el);
      el = el.nextElementSibling;
    }
    for (const el2 of toRemove)
      root.removeChild(el2);
    for (const sc of shapes) {
      if (!hashesInDom.get(sc.hash))
        root.appendChild(renderShape3(sc));
    }
  }

  // node_modules/chessground/dist/autoPieces.js
  function render3(state, autoPieceEl) {
    const autoPieces = state.drawable.autoShapes.filter((autoShape) => autoShape.piece);
    const autoPieceShapes = autoPieces.map((s) => {
      return {
        shape: s,
        hash: hash(s),
        current: false
      };
    });
    syncShapes2(autoPieceShapes, autoPieceEl, (shape) => renderShape2(state, shape, state.dom.bounds()));
  }
  function renderResized2(state) {
    var _a;
    const asWhite = whitePov(state), posToTranslate2 = posToTranslate(state.dom.bounds());
    let el = (_a = state.dom.elements.autoPieces) === null || _a === void 0 ? void 0 : _a.firstChild;
    while (el) {
      translateAndScale(el, posToTranslate2(key2pos(el.cgKey), asWhite), el.cgScale);
      el = el.nextSibling;
    }
  }
  function renderShape2(state, { shape, hash: hash2 }, bounds) {
    var _a, _b, _c;
    const orig = shape.orig;
    const role = (_a = shape.piece) === null || _a === void 0 ? void 0 : _a.role;
    const color = (_b = shape.piece) === null || _b === void 0 ? void 0 : _b.color;
    const scale = (_c = shape.piece) === null || _c === void 0 ? void 0 : _c.scale;
    const pieceEl = createEl("piece", `${role} ${color}`);
    pieceEl.setAttribute("cgHash", hash2);
    pieceEl.cgKey = orig;
    pieceEl.cgScale = scale;
    translateAndScale(pieceEl, posToTranslate(bounds)(key2pos(orig), whitePov(state)), scale);
    return pieceEl;
  }
  var hash = (autoPiece) => {
    var _a, _b, _c;
    return [autoPiece.orig, (_a = autoPiece.piece) === null || _a === void 0 ? void 0 : _a.role, (_b = autoPiece.piece) === null || _b === void 0 ? void 0 : _b.color, (_c = autoPiece.piece) === null || _c === void 0 ? void 0 : _c.scale].join(",");
  };

  // node_modules/chessground/dist/chessground.js
  function Chessground(element, config) {
    const maybeState = defaults();
    configure(maybeState, config || {});
    function redrawAll() {
      const prevUnbind = "dom" in maybeState ? maybeState.dom.unbind : void 0;
      const elements = renderWrap(element, maybeState), bounds = memo(() => elements.board.getBoundingClientRect()), redrawNow = (skipSvg) => {
        render2(state);
        if (elements.autoPieces)
          render3(state, elements.autoPieces);
        if (!skipSvg && elements.svg)
          renderSvg(state, elements.svg, elements.customSvg);
      }, onResize = () => {
        updateBounds(state);
        renderResized(state);
        if (elements.autoPieces)
          renderResized2(state);
      };
      const state = maybeState;
      state.dom = {
        elements,
        bounds,
        redraw: debounceRedraw(redrawNow),
        redrawNow,
        unbind: prevUnbind
      };
      state.drawable.prevSvgHash = "";
      updateBounds(state);
      redrawNow(false);
      bindBoard(state, onResize);
      if (!prevUnbind)
        state.dom.unbind = bindDocument(state, onResize);
      state.events.insert && state.events.insert(elements);
      return state;
    }
    return start3(redrawAll(), redrawAll);
  }
  function debounceRedraw(redrawNow) {
    let redrawing = false;
    return () => {
      if (redrawing)
        return;
      redrawing = true;
      requestAnimationFrame(() => {
        redrawNow();
        redrawing = false;
      });
    };
  }

  // src/board.js
  function destsOf(chess) {
    const dests = /* @__PURE__ */ new Map();
    for (const m of chess.moves({ verbose: true })) {
      if (!dests.has(m.from)) dests.set(m.from, []);
      dests.get(m.from).push(m.to);
    }
    return dests;
  }
  var Board = class {
    /**
     * el : conteneur ; opts : { orientation, onMove(moveObj) , viewOnly, coordinates }
     */
    constructor(el, opts = {}) {
      this.el = el;
      this.opts = opts;
      this.wrap = h("div", { class: "board-wrap" });
      el.append(this.wrap);
      this.cg = Chessground(this.wrap, {
        orientation: opts.orientation || "white",
        coordinates: opts.coordinates !== false,
        viewOnly: !!opts.viewOnly,
        animation: { enabled: true, duration: 180 },
        highlight: { lastMove: true, check: true },
        movable: { free: false, showDests: true, events: { after: (o, d) => this._after(o, d) } },
        premovable: { enabled: false },
        draggable: { enabled: !opts.viewOnly, showGhost: true },
        drawable: { enabled: true, visible: true },
        fen: opts.fen || "start"
      });
      this.chess = new Chess(opts.fen || void 0);
      this.canMove = () => true;
      window.__board = this;
    }
    // Affiche une position (chess.js) et autorise les coups pour `color` ('white'|'black'|'both'|null)
    set(chess, { color = null, lastMove = null, shapes = [] } = {}) {
      this.chess = chess;
      const turn = chess.turn() === "w" ? "white" : "black";
      const movableColor = color === "both" ? turn : color === turn ? turn : void 0;
      this.cg.set({
        fen: chess.fen(),
        turnColor: turn,
        lastMove: lastMove || void 0,
        check: chess.inCheck() ? turn : false,
        movable: { color: movableColor, dests: movableColor ? destsOf(chess) : /* @__PURE__ */ new Map() }
      });
      this.cg.setAutoShapes(shapes);
    }
    shapes(list) {
      this.cg.setAutoShapes(list || []);
    }
    orientation(o) {
      this.cg.set({ orientation: o });
    }
    flip() {
      this.cg.toggleOrientation();
    }
    async _after(orig, dest) {
      const piece = this.chess.get(orig);
      let promotion;
      if (piece && piece.type === "p" && (dest[1] === "8" || dest[1] === "1")) {
        promotion = await this._askPromotion(piece.color);
        if (!promotion) {
          this.set(this.chess, { color: "both" });
          return;
        }
      }
      if (this.opts.onMove) this.opts.onMove({ from: orig, to: dest, promotion });
    }
    _askPromotion(color) {
      return new Promise((res) => {
        const names = { q: "Dame", r: "Tour", b: "Fou", n: "Cavalier" };
        const glyph = color === "w" ? { q: "\u2655", r: "\u2656", b: "\u2657", n: "\u2658" } : { q: "\u265B", r: "\u265C", b: "\u265D", n: "\u265E" };
        const box = h(
          "div",
          { class: "promo" },
          h(
            "div",
            { class: "promo-box", role: "dialog", "aria-label": "Promotion" },
            h("div", { class: "promo-title" }, "Promotion du pion"),
            h("div", { class: "promo-row" }, ...["q", "r", "b", "n"].map((p) => h("button", { class: "promo-btn", title: names[p], "aria-label": names[p], onclick: () => {
              box.remove();
              res(p);
            } }, glyph[p]))),
            h("button", { class: "btn ghost small", onclick: () => {
              box.remove();
              res(null);
            } }, "Annuler")
          )
        );
        this.wrap.append(box);
      });
    }
    destroy() {
      this.cg.destroy();
      this.wrap.remove();
    }
  };
  function arrow(uci, brush = "green") {
    return { orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush };
  }

  // src/play.js
  var TCS = [
    { id: "3+2", label: "3 min + 2 s", base: 180, inc: 2 },
    { id: "5+3", label: "5 min + 3 s", base: 300, inc: 3 },
    { id: "10+5", label: "10 min + 5 s", base: 600, inc: 5 },
    { id: "15+10", label: "15 min + 10 s", base: 900, inc: 10 },
    { id: "30+0", label: "30 min", base: 1800, inc: 0 },
    { id: "none", label: "Sans pendule", base: 0, inc: 0 }
  ];
  var tcOf = (id) => TCS.find((t) => t.id === id) || TCS[2];
  var GOOD = ["Bon coup.", "Bien jou\xE9.", "Solide.", "Coup juste.", "Rien \xE0 redire."];
  function playView(root, params = {}) {
    let g = null;
    let chess = null;
    let board = null;
    let tick = null, lastTick = 0;
    let thinking = false;
    let destroyed = false;
    const analysis = [];
    let hintShown = false;
    const el = {};
    const view = h("div", { class: "view" });
    root.append(view);
    const col = h("div", { class: "board-col" });
    el.top = h("div", { class: "player" });
    el.boardHolder = h("div", { class: "board-holder" });
    el.bottom = h("div", { class: "player" });
    col.append(el.top, el.boardHolder, el.bottom);
    el.side = h("aside", { class: "side" });
    view.append(col, el.side);
    board = new Board(el.boardHolder, { onMove: (m) => userMove2(m), coordinates: store.settings.coords });
    function playerBar(isMe) {
      const color = isMe ? g.color : g.color === "w" ? "b" : "w";
      const lvl = LEVELS[g.level - 1];
      const name = isMe ? store.settings.name : `Stockfish \xB7 niveau ${g.level}`;
      const sub = isMe ? color === "w" ? "Blancs" : "Noirs" : `${lvl.label} \xB7 ${color === "w" ? "Blancs" : "Noirs"}`;
      const initials = (store.settings.name || "Moi").split(/\s+/).map((s) => s[0]).join("").slice(0, 2).toUpperCase();
      const clk = h("div", { class: "clock", id: isMe ? "clk-me" : "clk-op" }, g.tc ? fmtClock(g.clocks[color]) : "\u2014");
      return [h(
        "div",
        { class: "who" },
        h("div", { class: "avatar" + (isMe ? " me" : "") }, isMe ? initials : "\u265A"),
        h("div", {}, h("div", { class: "pname" }, name), h("div", { class: "psub" }, sub))
      ), clk];
    }
    function renderPlayers() {
      el.top.replaceChildren(...playerBar(false));
      el.bottom.replaceChildren(...playerBar(true));
      updateClocks();
    }
    function updateClocks() {
      if (!g) return;
      const me = g.color, op = me === "w" ? "b" : "w";
      const turn = chess.turn();
      for (const [id, c] of [["clk-me", me], ["clk-op", op]]) {
        const n = document.getElementById(id);
        if (!n) continue;
        n.textContent = g.tc ? fmtClock(g.clocks[c]) : "\u2014";
        n.classList.toggle("active", !g.result && turn === c && g.started);
        n.classList.toggle("low", !!g.tc && g.clocks[c] < 2e4 && !g.result);
      }
    }
    function renderSide() {
      const tc = g.tc ? tcOf(g.tcId).label : "Sans pendule";
      const opening = g.opening ? `${g.eco} \xB7 ${g.opening}` : g.startFen ? "Position choisie" : "Nouvelle partie";
      el.moves = h("div", { class: "moves", role: "list", "aria-label": "Feuille de partie" });
      el.coach = h("div", { class: "coach", "aria-live": "polite" });
      const panel = h(
        "section",
        { class: "panel game-panel" },
        h(
          "div",
          { class: "game-head" },
          h("div", { class: "label" }, g.result ? "Partie termin\xE9e" : "Partie en cours"),
          h("h2", { style: { marginTop: "4px", fontSize: "20px" } }, opening),
          h("div", { class: "psub", style: { marginTop: "2px" } }, `${tc}${g.takebacks || g.hints ? " \xB7 non class\xE9e" : ""}`)
        ),
        el.moves
      );
      if (g.result) {
        panel.append(h(
          "div",
          { class: "result" },
          h("div", { class: "big" }, resultText()),
          h("div", { class: "psub", style: { marginTop: "4px" } }, g.termination)
        ));
        panel.append(h(
          "div",
          { class: "actions" },
          h("button", { class: "btn primary", onclick: () => nav.go("analyse", { gameId: g.id, full: true }) }, "Analyser la partie"),
          h("button", { class: "btn", onclick: () => newGameDialog() }, "Nouvelle partie"),
          h("button", { class: "btn", style: { gridColumn: "span 2" }, onclick: () => startGame({ ...g.setup, color: g.color === "w" ? "b" : "w" }) }, "Revanche (couleurs invers\xE9es)")
        ));
      } else {
        if (g.coach) panel.append(el.coach);
        el.btnHint = h("button", { class: "btn", onclick: hint }, "Indice");
        el.btnUndo = h("button", { class: "btn", onclick: takeback }, "Annuler le coup");
        panel.append(h(
          "div",
          { class: "actions" },
          el.btnHint,
          el.btnUndo,
          h("button", { class: "btn", onclick: offerDraw }, "Proposer nulle"),
          h("button", { class: "btn danger", onclick: resign }, "Abandonner")
        ));
      }
      el.side.replaceChildren(panel);
      renderMoves();
      if (g.coach && !g.result) setCoach(g.coachMsg || (g.moves.length ? "" : "Bonne partie ! Je commente tes coups au fil du jeu. Demande un <b>indice</b> si tu bloques."));
    }
    function resultText() {
      if (g.result === "1/2-1/2") return "Nulle \xBD-\xBD";
      const iWin = g.result === "1-0" && g.color === "w" || g.result === "0-1" && g.color === "b";
      return iWin ? `Victoire ${g.result}` : `D\xE9faite ${g.result}`;
    }
    function renderMoves() {
      if (!el.moves) return;
      const hist = chess.history({ verbose: true });
      const items = [];
      let num = g.startFen ? parseInt(g.startFen.split(" ")[5], 10) : 1;
      let i = 0;
      if (hist.length && hist[0].color === "b") {
        items.push(h("span", { class: "num" }, `${num}.`), h("span", { class: "mv" }, "\u2026"));
      }
      for (const m of hist) {
        if (m.color === "w") items.push(h("span", { class: "num" }, `${num}.`));
        const cls = analysis[i + 1] && analysis[i + 1].cls;
        const span = h(
          "span",
          { class: "mv" + (i === hist.length - 1 ? " cur" : ""), role: "listitem" },
          sanFr(m.san),
          cls ? h("span", { class: "sym-" + cls }, { gaffe: "??", erreur: "?", imprecision: "?!" }[cls]) : null
        );
        items.push(span);
        if (m.color === "b") num++;
        i++;
      }
      el.moves.replaceChildren(...items);
      el.moves.scrollTop = el.moves.scrollHeight;
    }
    function setCoach(html) {
      if (!el.coach) return;
      g.coachMsg = html;
      el.coach.innerHTML = ICON.bulb + `<div>${html ? "<b>Coach :</b> " + html : '<span class="muted">Le coach observe\u2026</span>'}</div>`;
    }
    function sync(shapes = []) {
      const hist = chess.history({ verbose: true });
      const last = hist[hist.length - 1];
      const mine = !g.result && !thinking && chess.turn() === g.color;
      board.set(chess, { color: mine ? g.color === "w" ? "white" : "black" : null, lastMove: last ? [last.from, last.to] : null, shapes });
      renderMoves();
      updateClocks();
      if (el.btnUndo) el.btnUndo.disabled = g.moves.length < 1 || !!g.result;
    }
    function save() {
      store.current = g.result ? null : g;
      store.saveCurrent();
    }
    async function startGame(setup) {
      engines.play.cancel();
      engines.analysis.cancel();
      const color = setup.color === "r" ? Math.random() < 0.5 ? "w" : "b" : setup.color;
      const tc = tcOf(setup.tc);
      g = {
        id: uid(),
        date: Date.now(),
        setup: { ...setup },
        color,
        level: setup.level,
        coach: setup.coach,
        tcId: tc.id,
        tc: tc.base ? { base: tc.base * 1e3, inc: tc.inc * 1e3 } : null,
        clocks: { w: tc.base * 1e3, b: tc.base * 1e3 },
        startFen: setup.fen || null,
        moves: [],
        result: null,
        termination: "",
        takebacks: 0,
        hints: 0,
        started: false,
        eco: "",
        opening: ""
      };
      analysis.length = 0;
      chess = new Chess(g.startFen || void 0);
      board.orientation(color === "w" ? "white" : "black");
      renderPlayers();
      renderSide();
      sync();
      save();
      analyseCurrent();
      if (chess.turn() !== g.color) engineMove();
      startTicking();
    }
    function resume(saved) {
      g = saved;
      chess = new Chess(g.startFen || void 0);
      for (const san of g.moves) {
        try {
          chess.move(san);
        } catch {
          break;
        }
      }
      board.orientation(g.color === "w" ? "white" : "black");
      renderPlayers();
      renderSide();
      sync();
      analyseCurrent();
      if (!g.result && chess.turn() !== g.color) engineMove();
      startTicking();
    }
    function startTicking() {
      clearInterval(tick);
      lastTick = performance.now();
      tick = setInterval(() => {
        const now = performance.now();
        const dt = now - lastTick;
        lastTick = now;
        if (!g || g.result || !g.tc || !g.started) return;
        const c = chess.turn();
        g.clocks[c] -= dt;
        if (g.clocks[c] <= 0) {
          g.clocks[c] = 0;
          finish(c === "w" ? "0-1" : "1-0", c === g.color ? "Temps \xE9coul\xE9" : "Temps \xE9coul\xE9 pour Stockfish");
        }
        updateClocks();
      }, 100);
    }
    function applyMove(m) {
      let mv;
      try {
        mv = chess.move(m);
      } catch {
        return null;
      }
      g.moves.push(mv.san);
      if (g.tc && g.started) g.clocks[mv.color] += g.tc.inc;
      if (!g.started && g.moves.length >= 1) g.started = true;
      const op = findOpening(g.startFen, g.moves);
      if (op && op.name !== g.opening) {
        g.opening = op.name;
        g.eco = op.eco;
        const t = el.side.querySelector("h2");
        if (t) t.textContent = `${g.eco} \xB7 ${g.opening}`;
      }
      hintShown = false;
      return mv;
    }
    function userMove2(m) {
      if (!g || g.result || thinking || chess.turn() !== g.color) return;
      const mv = applyMove(m);
      if (!mv) {
        sync();
        return;
      }
      sync();
      save();
      analyseCurrent();
      if (checkEnd()) return;
      engineMove();
    }
    async function engineMove() {
      if (!g || g.result) return;
      thinking = true;
      sync();
      const lvl = LEVELS[g.level - 1];
      const myGame = g.id;
      const plyAt = g.moves.length;
      const remain = g.tc ? g.clocks[chess.turn()] : 6e4;
      let movetime = Math.max(250, Math.min(2500, remain / 35 + (g.tc ? g.tc.inc * 0.6 : 0)));
      if (g.level <= 4) movetime = 400;
      const t0 = performance.now();
      const limit = lvl.depth ? { depth: lvl.depth } : { movetime };
      const r = await engines.play.search({ fen: chess.fen(), limit, options: lvl.opts });
      const elapsed = performance.now() - t0;
      if (destroyed || !g || g.id !== myGame || g.moves.length !== plyAt || g.result || !r || r.cancelled) {
        thinking = false;
        return;
      }
      if (elapsed < 450) await new Promise((res) => setTimeout(res, 450 - elapsed));
      if (destroyed || g.id !== myGame || g.moves.length !== plyAt) {
        thinking = false;
        return;
      }
      thinking = false;
      if (!r.bestmove) {
        checkEnd();
        return;
      }
      applyMove(uciToMove(r.bestmove));
      sync();
      save();
      analyseCurrent();
      checkEnd();
    }
    async function analyseCurrent() {
      if (!g) return;
      const ply = g.moves.length;
      const fen = chess.fen();
      const myGame = g.id;
      if (chess.isGameOver()) return;
      const r = await engines.analysis.search({ fen, limit: { depth: 13 } });
      if (!r || r.cancelled || !g || g.id !== myGame || !r.lines.length) return;
      const best = r.lines[0];
      analysis[ply] = { cp: toCp(whiteScore(best.score, fen)), best: best.pv[0], pv: best.pv, fen };
      if (g.moves.length === ply) {
        const prevPly = ply - 1;
        if (prevPly >= 0 && analysis[prevPly] && whoPlayed(prevPly) === g.color) commentOn(prevPly);
        if (hintShown && analysis[ply]) board.shapes([arrow(analysis[ply].best)]);
      }
    }
    function whoPlayed(ply) {
      const startTurn = g.startFen ? g.startFen.split(" ")[1] : "w";
      return ply % 2 === 0 ? startTurn : startTurn === "w" ? "b" : "w";
    }
    function commentOn(ply) {
      const before = analysis[ply], after = analysis[ply + 1];
      if (!before || !after) return;
      const sign = g.color === "w" ? 1 : -1;
      const wb = winPct(sign * before.cp), wa = winPct(sign * after.cp);
      const cls = classify(wb, wa);
      after.cls = cls;
      renderMoves();
      if (!g.coach) return;
      const played = g.moves[ply];
      const bestFr = pvToFr(before.fen, [before.best], 1).replace(/^\d+\.(\.\.\.|…)?/, "");
      const playedUci = (() => {
        const c = new Chess(before.fen);
        try {
          const m = c.move(played);
          return m.from + m.to + (m.promotion || "");
        } catch {
          return "";
        }
      })();
      if (cls) {
        const msg = { gaffe: "A\xEFe, c'est une <b>gaffe</b>.", erreur: "C'est une <b>erreur</b>.", imprecision: "Petite <b>impr\xE9cision</b>." }[cls];
        setCoach(`${msg} ${bestFr} \xE9tait plus fort.`);
      } else if (playedUci === before.best) {
        setCoach(`Excellent, ${sanFr(played)} est le meilleur coup !`);
      } else if (g.moves.length <= 16 && g.opening) {
        setCoach(`${GOOD[ply % GOOD.length]} On est dans : ${g.opening}.`);
      } else {
        setCoach(GOOD[ply % GOOD.length]);
      }
    }
    function checkEnd() {
      if (!chess.isGameOver()) return false;
      if (chess.isCheckmate()) finish(chess.turn() === "w" ? "0-1" : "1-0", "\xC9chec et mat");
      else if (chess.isStalemate()) finish("1/2-1/2", "Pat");
      else if (chess.isInsufficientMaterial()) finish("1/2-1/2", "Mat\xE9riel insuffisant");
      else if (chess.isThreefoldRepetition()) finish("1/2-1/2", "Nulle par r\xE9p\xE9tition");
      else finish("1/2-1/2", "R\xE8gle des 50 coups");
      return true;
    }
    function finish(result, termination) {
      if (!g || g.result) return;
      engines.play.cancel();
      thinking = false;
      g.result = result;
      g.termination = termination;
      const me = store.settings.name || "Moi";
      const bot = `Stockfish niv. ${g.level}`;
      const rec = {
        id: g.id,
        date: g.date,
        white: g.color === "w" ? me : bot,
        black: g.color === "b" ? me : bot,
        result,
        termination,
        moves: g.moves.slice(),
        startFen: g.startFen,
        eco: g.eco,
        opening: g.opening,
        timeControl: g.tc ? `${g.tc.base / 1e3}+${g.tc.inc / 1e3}` : "-",
        tcLabel: g.tc ? tcOf(g.tcId).label : "Sans pendule",
        level: g.level,
        userColor: g.color,
        source: "jeu",
        takebacks: g.takebacks,
        hints: g.hints
      };
      store.games.unshift(rec);
      store.saveGames();
      save();
      renderSide();
      sync();
      updateClocks();
      toast(`${resultText()} \u2014 ${termination}`);
    }
    async function hint() {
      if (!g || g.result || chess.turn() !== g.color) {
        toast("Attends ton tour pour demander un indice.");
        return;
      }
      g.hints++;
      hintShown = true;
      const a = analysis[g.moves.length];
      if (a) {
        board.shapes([arrow(a.best)]);
        if (g.coach) setCoach(`Regarde la fl\xE8che : ${pvToFr(a.fen, [a.best], 1).replace(/^\d+\.(\.\.\.|…)?/, "")} est le coup recommand\xE9.`);
      } else toast("Le coach r\xE9fl\xE9chit\u2026 l'indice arrive.");
      renderSide();
      sync(a ? [arrow(a.best)] : []);
    }
    async function takeback() {
      if (!g || g.result || g.moves.length === 0) return;
      engines.play.cancel();
      thinking = false;
      const undoOne = () => {
        chess.undo();
        g.moves.pop();
        analysis.length = Math.min(analysis.length, g.moves.length + 1);
      };
      const myLastIndex = (() => {
        for (let i = g.moves.length - 1; i >= 0; i--) if (whoPlayed(i) === g.color) return i;
        return -1;
      })();
      if (myLastIndex < 0) {
        toast("Aucun de tes coups \xE0 annuler.");
        return;
      }
      while (g.moves.length > myLastIndex) undoOne();
      g.takebacks++;
      renderSide();
      sync();
      save();
      analyseCurrent();
      if (chess.turn() !== g.color) engineMove();
    }
    async function offerDraw() {
      if (!g || g.result) return;
      const a = analysis[g.moves.length];
      if (g.moves.length < 30) {
        toast("Stockfish refuse : il est encore t\xF4t dans la partie.");
        return;
      }
      const opSign = g.color === "w" ? -1 : 1;
      if (a && opSign * a.cp <= 25) finish("1/2-1/2", "Nulle par accord mutuel");
      else toast("Stockfish refuse la nulle.");
    }
    async function resign() {
      if (!g || g.result) return;
      const ok = await confirmBox("Abandonner la partie ?", "La partie sera enregistr\xE9e comme perdue dans \xAB Mes parties \xBB.", "Abandonner", true);
      if (ok) finish(g.color === "w" ? "0-1" : "1-0", "Abandon");
    }
    async function newGameDialog(prefill = {}) {
      const s = { color: store.settings.color, level: store.settings.level, tc: store.settings.tc, coach: store.settings.coach, ...prefill };
      const segColor = h("div", { class: "seg" });
      const colors2 = [["w", "Blancs"], ["b", "Noirs"], ["r", "Au hasard"]];
      const drawColor = () => segColor.replaceChildren(...colors2.map(([v, l]) => h("button", { class: s.color === v ? "on" : "", onclick: () => {
        s.color = v;
        drawColor();
      } }, l)));
      drawColor();
      const lvlLabel = h("span", { style: { color: "#fff", fontWeight: "600" } });
      const showLvl = () => {
        lvlLabel.textContent = `Niveau ${s.level} \xB7 ${LEVELS[s.level - 1].label}`;
      };
      showLvl();
      const range = h("input", { type: "range", min: 1, max: 12, value: s.level, "aria-label": "Niveau de Stockfish", oninput: (e) => {
        s.level = +e.target.value;
        showLvl();
      } });
      const sel = h("select", { "aria-label": "Cadence", onchange: (e) => {
        s.tc = e.target.value;
      } }, ...TCS.map((t) => h("option", { value: t.id, selected: t.id === s.tc }, t.label)));
      const coach = h("input", { type: "checkbox", checked: s.coach, onchange: (e) => {
        s.coach = e.target.checked;
      } });
      const body = h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "18px" } },
        prefill.fen ? h("div", { class: "chip" }, "D\xE9part depuis une position choisie") : null,
        h("div", { class: "field" }, h("div", { class: "label" }, "Je joue avec"), segColor),
        h("div", { class: "field" }, h("div", { class: "label" }, "Force de l'ordinateur"), lvlLabel, range),
        h("div", { class: "field" }, h("div", { class: "label" }, "Cadence"), sel),
        h("label", { class: "check" }, coach, "Activer le coach (commentaires et indices)")
      );
      const ok = await modal("Nouvelle partie", body, [{ label: "Annuler", value: false, cls: "ghost" }, { label: "Commencer", value: true, cls: "primary" }]);
      if (!ok) {
        if (!g) renderEmpty();
        return;
      }
      Object.assign(store.settings, { color: s.color, level: s.level, tc: s.tc, coach: s.coach });
      store.saveSettings();
      if (g && !g.result && g.moves.length > 0) {
        finish(g.color === "w" ? "0-1" : "1-0", "Abandon (nouvelle partie)");
      }
      startGame({ ...s, fen: prefill.fen || null });
    }
    function renderEmpty() {
      chess = new Chess();
      board.set(chess, {});
      el.top.replaceChildren();
      el.bottom.replaceChildren();
      el.side.replaceChildren(h(
        "section",
        { class: "panel", style: { padding: "24px", display: "flex", flexDirection: "column", gap: "14px" } },
        h("h2", {}, "Pr\xEAt \xE0 jouer ?"),
        h("div", { class: "muted", style: { lineHeight: "1.5" } }, "Choisis ta couleur, la force de Stockfish et la cadence."),
        h("button", { class: "btn primary", onclick: () => newGameDialog() }, "Nouvelle partie")
      ));
    }
    if (params.fen) newGameDialog({ fen: params.fen });
    else if (store.current && !store.current.result) resume(store.current);
    else {
      renderEmpty();
      newGameDialog();
    }
    const onResize = () => board.cg.redrawAll();
    window.addEventListener("resize", onResize);
    return {
      newGame: () => newGameDialog(),
      destroy() {
        destroyed = true;
        clearInterval(tick);
        window.removeEventListener("resize", onResize);
        engines.play.cancel();
        engines.analysis.cancel();
        if (g && !g.result) save();
        board.destroy();
        view.remove();
      }
    };
  }

  // src/analyse.js
  var DEPTH_FULL = 14;
  function analyseView(root, params = {}) {
    let game = null;
    let line = [];
    let variation = false;
    let idx = 0;
    let fens = [];
    let engineOn = true;
    let destroyed = false;
    let running = false;
    const view = h("div", { class: "view ana" });
    root.append(view);
    const left = h("div", { class: "ana-left", style: { display: "flex", gap: "10px", alignItems: "flex-start" } });
    const evalbar = h("div", { class: "evalbar", role: "img", "aria-label": "Barre d'\xE9valuation" });
    const evalWhite = h("div", { class: "white", style: { height: "50%" } });
    const evalTxt = h("div", { class: "txt" });
    evalbar.append(evalWhite, evalTxt);
    const col = h("div", { class: "board-col" });
    const head = h("div", { class: "player", style: { height: "40px" } });
    const holder = h("div", { class: "board-holder" });
    const navRow = h("div", { style: { display: "flex", gap: "8px", justifyContent: "center", flexWrap: "wrap" } });
    col.append(head, holder, navRow);
    evalbar.style.height = "var(--board)";
    evalbar.style.marginTop = "52px";
    left.append(evalbar, col);
    const side = h("aside", { class: "side wide" });
    view.append(left, side);
    const board = new Board(holder, { onMove: (m) => explore(m), coordinates: store.settings.coords });
    const B = (label, aria, fn) => h("button", { class: "btn icon", "aria-label": aria, title: aria, onclick: fn }, label);
    navRow.append(
      B("\u23EE", "D\xE9but de la partie", () => goto(0)),
      B("\u25C0", "Coup pr\xE9c\xE9dent", () => goto(idx - 1)),
      B("\u25B6", "Coup suivant", () => goto(idx + 1)),
      B("\u23ED", "Fin de la partie", () => goto(line.length)),
      h("button", { class: "btn", onclick: () => board.flip() }, "Retourner l'\xE9chiquier")
    );
    const secEngine = h("section", { class: "panel", style: { padding: "16px 18px" } });
    const secGraph = h("section", { class: "panel", style: { padding: "16px 18px" } });
    const secReview = h("section", { class: "panel", style: { padding: "16px 18px", display: "flex", flexDirection: "column", gap: "12px" } });
    const secMoves = h("section", { class: "panel", style: { padding: "12px 6px", maxHeight: "260px", display: "flex", flexDirection: "column" } });
    const movesBox = h("div", { class: "moves", style: { padding: "4px 10px" } });
    secMoves.append(movesBox);
    side.append(secEngine, secGraph, secReview, secMoves);
    const engHead = h("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center" } });
    const engDepth = h("span", { class: "psub" });
    const engToggle = h("label", { class: "check", style: { fontSize: "13px" } }, h("input", { type: "checkbox", checked: true, onchange: (e) => {
      engineOn = e.target.checked;
      runEngine();
    } }), "Moteur");
    engHead.append(h("div", { class: "label" }, "Moteur \xB7 Stockfish 16"), h("div", { style: { display: "flex", gap: "12px", alignItems: "center" } }, engDepth, engToggle));
    const linesBox = h("div", { class: "lines" });
    secEngine.append(engHead, linesBox);
    function load(g) {
      game = g;
      line = g.moves.slice();
      variation = false;
      computeFens();
      renderHead();
      renderReview();
      idx = params.ply !== void 0 ? Math.min(params.ply, line.length) : 0;
      goto(params.ply !== void 0 ? idx : 0);
      if (params.full && !g.analysis) fullAnalysis();
    }
    function computeFens() {
      const c = new Chess(game.startFen || void 0);
      fens = [c.fen()];
      for (const san of line) {
        try {
          c.move(san);
        } catch {
          break;
        }
        fens.push(c.fen());
      }
      line = line.slice(0, fens.length - 1);
    }
    function renderHead() {
      const g = game;
      head.replaceChildren(
        h("div", {}, h("span", { class: "pname" }, g.white || "Blancs"), h("span", { class: "muted" }, "  vs  "), h("span", { class: "pname" }, g.black || "Noirs")),
        h("div", { class: "psub", style: { textAlign: "right" } }, [g.date ? fmtDateLong(g.date) : null, g.result && g.result !== "*" ? g.result : null, g.opening || null].filter(Boolean).join(" \xB7 "))
      );
    }
    function goto(i) {
      i = Math.max(0, Math.min(line.length, i));
      idx = i;
      const c = new Chess(fens[i]);
      let last = null;
      if (i > 0) {
        const p = new Chess(fens[i - 1]);
        try {
          const m = p.move(line[i - 1]);
          last = [m.from, m.to];
        } catch {
        }
      }
      board.set(c, { color: "both", lastMove: last });
      renderMoves();
      drawGraph();
      runEngine();
      showStoredEval();
    }
    function explore(m) {
      const c = new Chess(fens[idx]);
      let mv;
      try {
        mv = c.move(m);
      } catch {
        goto(idx);
        return;
      }
      if (!variation && idx < line.length && line[idx] === mv.san) {
        goto(idx + 1);
        return;
      }
      if (!variation) {
        variation = true;
        game._mainline = game.moves.slice();
      }
      line = line.slice(0, idx).concat([mv.san]);
      computeFens();
      goto(idx + 1);
      renderReview();
    }
    function backToGame() {
      variation = false;
      line = game.moves.slice();
      computeFens();
      goto(Math.min(idx, line.length));
      renderReview();
    }
    function renderMoves() {
      const items = [];
      const c = new Chess(game.startFen || void 0);
      let num = c.moveNumber();
      if (c.turn() === "b" && line.length) items.push(h("span", { class: "num" }, `${num}.`), h("span", { class: "mv" }, "\u2026"));
      const A = !variation && game.analysis;
      line.forEach((san, i) => {
        const white = new Chess(fens[i]).turn() === "w";
        if (white) items.push(h("span", { class: "num" }, `${num}.`));
        const cls = A && A.cls ? A.cls[i] : null;
        items.push(h("button", { class: "mv" + (i + 1 === idx ? " cur" : ""), onclick: () => goto(i + 1) }, sanFr(san), cls ? h("span", { class: "sym-" + cls }, SYMBOL[cls]) : null));
        if (!white) num++;
      });
      if (!line.length) items.push(h("span", { class: "muted", style: { gridColumn: "span 3", padding: "6px" } }, "Aucun coup. Joue sur l'\xE9chiquier pour explorer."));
      movesBox.replaceChildren(...items);
      const cur = movesBox.querySelector(".cur");
      if (cur) cur.scrollIntoView({ block: "nearest" });
    }
    let engineGen = 0;
    async function runEngine() {
      if (running) {
        linesBox.replaceChildren(h("div", { class: "muted" }, "Analyse compl\xE8te en cours\u2026"));
        return;
      }
      engineGen++;
      const my = engineGen;
      engines.analysis.cancel();
      linesBox.replaceChildren();
      engDepth.textContent = "";
      const fen = fens[idx];
      const c = new Chess(fen);
      if (!engineOn) {
        linesBox.append(h("div", { class: "muted" }, "Moteur arr\xEAt\xE9."));
        board.shapes([]);
        return;
      }
      if (c.isGameOver()) {
        linesBox.append(h("div", { class: "muted" }, c.isCheckmate() ? "\xC9chec et mat." : "Partie nulle."));
        board.shapes([]);
        setEval(c.isCheckmate() ? { mate: 0, side: c.turn() } : { cp: 0 });
        return;
      }
      if (running) {
        linesBox.append(h("div", { class: "muted" }, "Analyse compl\xE8te en cours\u2026"));
        return;
      }
      await new Promise((r) => setTimeout(r, 120));
      if (my !== engineGen || destroyed) return;
      await engines.analysis.search({
        fen,
        limit: { depth: 22 },
        multipv: 3,
        onInfo: (lines) => {
          if (my !== engineGen || destroyed) return;
          engDepth.textContent = `profondeur ${lines[0].depth}`;
          linesBox.replaceChildren(...lines.map((l) => {
            const ws = whiteScore(l.score, fen);
            const neg = toCp(ws) < 0;
            return h("div", { class: "line" }, h("span", { class: "score" + (neg ? " neg" : "") }, fmtScore(ws)), h("span", {}, pvToFr(fen, l.pv, 9)));
          }));
          const best = lines[0];
          setEval(whiteScore(best.score, fen));
          board.shapes(best.pv[0] ? [arrow(best.pv[0], "green")] : []);
        }
      });
    }
    function setEval(ws) {
      let pct;
      if (ws.mate === 0) pct = ws.side === "w" ? 0 : 100;
      else pct = winPct(toCp(ws));
      evalWhite.style.height = pct + "%";
      const txt = ws.mate === 0 ? "#" : fmtScore(ws);
      evalTxt.textContent = txt;
      evalTxt.style.bottom = pct >= 50 ? "4px" : "auto";
      evalTxt.style.top = pct < 50 ? "4px" : "auto";
      evalTxt.style.color = pct >= 50 ? "#15171c" : "#fff";
      evalbar.setAttribute("aria-label", `\xC9valuation : ${txt}`);
    }
    function showStoredEval() {
      const A = !variation && game.analysis;
      if (A && A.evals[idx] !== void 0 && !engineOn) setEval({ cp: A.evals[idx] });
    }
    function drawGraph() {
      const A = !variation && game.analysis;
      secGraph.replaceChildren(h("div", { class: "label" }, "Courbe d'\xE9valuation"));
      if (!A) {
        secGraph.append(h("div", { class: "muted", style: { marginTop: "10px", fontSize: "14px" } }, "Lance l'analyse compl\xE8te pour afficher la courbe."));
        return;
      }
      const W = 500, H = 110, n = A.evals.length - 1 || 1;
      const pts = A.evals.map((cp, i) => [i / n * W, H - winPct(cp) / 100 * H]);
      const NS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(NS, "svg");
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.setAttribute("preserveAspectRatio", "none");
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", "Courbe d'\xE9valuation de la partie, cliquer pour aller au coup");
      svg.style.cssText = "display:block;width:100%;height:110px;margin-top:10px;cursor:pointer";
      const area = `M0 ${H} ` + pts.map((p) => `L${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ") + ` L${W} ${H} Z`;
      svg.innerHTML = `<rect width="${W}" height="${H}" fill="#2a2d33"/><path d="${area}" fill="#e9e5dc" opacity=".9"/><line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" stroke="#E0A43B" stroke-opacity=".5"/>` + A.cls.map((c, i) => c && c !== "imprecision" ? `<circle cx="${pts[i + 1][0]}" cy="${pts[i + 1][1]}" r="4.5" fill="${c === "gaffe" ? "#e06a62" : "#e8904a"}"/>` : "").join("") + `<line x1="${idx / n * W}" y1="0" x2="${idx / n * W}" y2="${H}" stroke="#E0A43B" stroke-width="2"/>`;
      svg.addEventListener("click", (e) => {
        const r = svg.getBoundingClientRect();
        goto(Math.round((e.clientX - r.left) / r.width * n));
      });
      secGraph.append(svg);
    }
    function renderReview() {
      secReview.replaceChildren(h("div", { class: "label" }, "Bilan de la partie"));
      if (variation) {
        secReview.append(
          h("div", { class: "muted", style: { fontSize: "14px" } }, "Tu explores une variante. La partie d'origine n'est pas modifi\xE9e."),
          h("button", { class: "btn", onclick: backToGame }, "Revenir \xE0 la partie")
        );
        return;
      }
      const A = game.analysis;
      if (!A) {
        secReview.append(
          h("div", { class: "muted", style: { fontSize: "14px", lineHeight: "1.5" } }, "Stockfish passe en revue chaque coup : pr\xE9cision, impr\xE9cisions, erreurs et gaffes."),
          h("button", { class: "btn primary", onclick: fullAnalysis, disabled: running || !line.length }, running ? "Analyse en cours\u2026" : "Lancer l'analyse compl\xE8te")
        );
        return;
      }
      const me = game.userColor || null;
      const sides = me ? [me] : ["w", "b"];
      for (const s of sides) {
        const st = A.stats[s];
        if (!me) secReview.append(h("div", { class: "psub" }, s === "w" ? `Blancs \xB7 ${game.white}` : `Noirs \xB7 ${game.black}`));
        secReview.append(h(
          "div",
          { class: "stats4" },
          h("div", { class: "stat" }, h("div", { class: "n" }, `${st.acc} %`), h("div", { class: "l" }, "Pr\xE9cision")),
          h("div", { class: "stat" }, h("div", { class: "n", style: { color: "var(--inacc)" } }, st.imprecision), h("div", { class: "l" }, "Impr\xE9cisions ?!")),
          h("div", { class: "stat" }, h("div", { class: "n", style: { color: "var(--warn)" } }, st.erreur), h("div", { class: "l" }, "Erreurs ?")),
          h("div", { class: "stat" }, h("div", { class: "n", style: { color: "var(--bad)" } }, st.gaffe), h("div", { class: "l" }, "Gaffes ??"))
        ));
      }
      const worst = A.worst && (me ? A.worst[me] : A.worst.w && A.worst.b ? A.worst.w.loss > A.worst.b.loss ? A.worst.w : A.worst.b : A.worst.w || A.worst.b);
      if (worst) {
        const i = worst.ply;
        const [, turn, , , , full] = fens[i].split(" ");
        const numTxt = turn === "w" ? `${full}.` : `${full}\u2026`;
        secReview.append(h(
          "button",
          { class: "panel", style: { textAlign: "left", padding: "12px 14px", background: "#2b1f1e", borderColor: "#4a2c29", color: "#e6d4d1", lineHeight: "1.45", fontSize: "14px" }, onclick: () => goto(i) },
          h("b", { style: { color: "#f08a80" } }, `Coup ${numTxt}${sanFr(game.moves[i])} ${SYMBOL[worst.cls] || ""}`),
          ` ${LABEL[worst.cls] || "Le coup le plus co\xFBteux"}. Le meilleur \xE9tait ${pvToFr(fens[i], [A.best[i]], 1).replace(/^\d+\.(\.\.\.|…)?/, "")} (${fmtScore({ cp: A.evals[i] })} avant le coup).`
        ));
      }
      const mistakes = collectMistakes();
      if (mistakes.length && (game.userColor || true)) {
        secReview.append(h("button", { class: "btn primary", onclick: addToTraining }, `Rejouer mes erreurs en exercices (${mistakes.length})`));
      }
      secReview.append(h("button", { class: "btn ghost small", onclick: fullAnalysis, disabled: running }, "Refaire l'analyse"));
    }
    function collectMistakes() {
      const A = game.analysis;
      if (!A) return [];
      const me = game.userColor;
      const out = [];
      A.cls.forEach((c, i) => {
        if (c !== "erreur" && c !== "gaffe") return;
        const mover = new Chess(fens[i]).turn();
        if (me && mover !== me) return;
        out.push({ id: `${game.id}-${i}`, fen: fens[i], best: A.best[i], played: game.moves[i], gameId: game.id, ply: i, cls: c, date: game.date, opp: mover === "w" ? game.black : game.white });
      });
      return out;
    }
    async function addToTraining() {
      const list = collectMistakes();
      const have = new Set(store.training.mistakes.map((m) => m.id));
      let n = 0;
      for (const m of list) if (!have.has(m.id)) {
        store.training.mistakes.push(m);
        n++;
      }
      await store.saveTraining();
      toast(n ? `${n} position${n > 1 ? "s" : ""} ajout\xE9e${n > 1 ? "s" : ""} \xE0 \xAB Mes erreurs \xBB` : "Ces positions sont d\xE9j\xE0 dans \xAB Mes erreurs \xBB");
      if (list.length) nav.go("train", { mode: "mistakes" });
    }
    async function fullAnalysis() {
      if (running || !line.length) return;
      running = true;
      engines.analysis.cancel();
      engineGen++;
      const g = game;
      const total = fens.length;
      const evals = [], best = [];
      const bar = h("div", {});
      const prog = h("div", { class: "progress" }, bar);
      const txt = h("div", { class: "psub" }, "Analyse en cours\u2026");
      secReview.replaceChildren(h("div", { class: "label" }, "Bilan de la partie"), txt, prog);
      for (let i = 0; i < total; i++) {
        if (destroyed) {
          running = false;
          return;
        }
        const c = new Chess(fens[i]);
        if (c.isCheckmate()) {
          evals[i] = c.turn() === "w" ? -1e4 : 1e4;
          best[i] = null;
        } else if (c.isGameOver()) {
          evals[i] = 0;
          best[i] = null;
        } else {
          const r = await engines.analysis.search({ fen: fens[i], limit: { depth: DEPTH_FULL } });
          if (!r || !r.lines.length) {
            running = false;
            renderReview();
            return;
          }
          evals[i] = toCp(whiteScore(r.lines[0].score, fens[i]));
          best[i] = r.lines[0].pv[0];
        }
        bar.style.width = `${Math.round((i + 1) / total * 100)}%`;
        txt.textContent = `Analyse du coup ${i + 1} sur ${total}\u2026`;
      }
      const cls = [], stats = { w: { acc: 0, n: 0, imprecision: 0, erreur: 0, gaffe: 0, sum: 0 }, b: { acc: 0, n: 0, imprecision: 0, erreur: 0, gaffe: 0, sum: 0 } };
      const worst = { w: null, b: null };
      for (let i = 0; i < total - 1; i++) {
        const mover = new Chess(fens[i]).turn();
        const sign = mover === "w" ? 1 : -1;
        const wb = winPct(sign * evals[i]), wa = winPct(sign * evals[i + 1]);
        const c = classify(wb, wa);
        cls[i] = c;
        const s = stats[mover];
        s.sum += moveAccuracy(wb, wa);
        s.n++;
        if (c) s[c]++;
        const loss = wb - wa;
        if (c && (!worst[mover] || loss > worst[mover].loss)) worst[mover] = { ply: i, loss, cls: c };
      }
      for (const k of ["w", "b"]) {
        stats[k].acc = stats[k].n ? Math.round(stats[k].sum / stats[k].n) : 0;
        delete stats[k].sum;
      }
      g.analysis = { evals, best, cls, stats, worst, depth: DEPTH_FULL, at: Date.now() };
      const saved = store.game(g.id);
      if (saved) {
        saved.analysis = g.analysis;
        await store.saveGames();
      }
      running = false;
      renderReview();
      drawGraph();
      renderMoves();
      runEngine();
      toast("Analyse termin\xE9e");
    }
    async function pasteDialog() {
      const ta = h("textarea", { rows: 8, placeholder: "Colle ici une partie au format PGN ou une position FEN", style: { width: "100%" } });
      const ok = await modal("Analyser une position ou une partie", ta, [{ label: "Annuler", value: false, cls: "ghost" }, { label: "Analyser", value: true, cls: "primary" }]);
      if (!ok) return;
      const t = ta.value.trim();
      if (!t) return;
      try {
        if (/^\s*([rnbqkpRNBQKP1-8]+\/){7}/.test(t)) {
          new Chess(t);
          params = {};
          load({ id: "libre-" + uid(), white: "Blancs", black: "Noirs", moves: [], startFen: t, result: "*" });
        } else {
          const c = new Chess();
          c.loadPgn(cleanPgn(splitPgn(t)[0] || t));
          const hd = c.header();
          const moves = c.history();
          const op = findOpening(hd.FEN || null, moves);
          params = {};
          load({ id: "libre-" + uid(), white: hd.White || "Blancs", black: hd.Black || "Noirs", result: hd.Result || "*", moves, startFen: hd.FEN || null, opening: hd.Opening || op && op.name || "" });
        }
      } catch (e) {
        toast("Je n'ai pas pu lire ce texte (PGN ou FEN invalide).");
      }
    }
    const onKey = (e) => {
      if (e.target.matches("input,textarea,select")) return;
      if (e.key === "ArrowLeft") {
        goto(idx - 1);
        e.preventDefault();
      }
      if (e.key === "ArrowRight") {
        goto(idx + 1);
        e.preventDefault();
      }
      if (e.key === "Home") goto(0);
      if (e.key === "End") goto(line.length);
    };
    document.addEventListener("keydown", onKey);
    const onResize = () => board.cg.redrawAll();
    window.addEventListener("resize", onResize);
    const toolbar = h(
      "div",
      { style: { display: "flex", gap: "8px", flexWrap: "wrap" } },
      h("button", { class: "btn small", onclick: () => nav.go("games") }, "Choisir une partie"),
      h("button", { class: "btn small", onclick: pasteDialog }, "Coller PGN / FEN"),
      h("button", { class: "btn small", onclick: () => nav.go("play", { fen: fens[idx] }) }, "Jouer cette position")
    );
    side.prepend(toolbar);
    let g0 = params.gameId ? store.game(params.gameId) : store.games[0];
    if (!g0) g0 = { id: "libre-" + uid(), white: "Blancs", black: "Noirs", moves: [], startFen: null, result: "*" };
    load(g0);
    return {
      destroy() {
        destroyed = true;
        engines.analysis.cancel();
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("resize", onResize);
        board.destroy();
        view.remove();
      }
    };
  }

  // src/games.js
  function gamesView(root) {
    let q = "", fRes = "all", fSrc = "all", sel = store.games[0] ? store.games[0].id : null;
    const view = h("div", { class: "view", style: { flexDirection: "column", alignItems: "stretch", gap: "18px" } });
    root.append(view);
    const fileImport = async () => {
      const text = await api.openPGN();
      if (!text) return;
      const chunks = splitPgn(text);
      let ok = 0, bad = 0;
      const me = store.settings.name;
      for (const ch of chunks) {
        try {
          const c = new Chess();
          c.loadPgn(cleanPgn(ch));
          const hd = c.header();
          const moves = c.history();
          if (!moves.length) {
            bad++;
            continue;
          }
          const op = findOpening(hd.FEN || null, moves);
          const d = hd.Date && /^\d{4}\.\d{2}\.\d{2}$/.test(hd.Date) ? (/* @__PURE__ */ new Date(hd.Date.replace(/\./g, "-") + "T12:00:00")).getTime() : Date.now();
          store.games.push({
            id: uid(),
            date: d,
            white: hd.White || "?",
            black: hd.Black || "?",
            result: hd.Result || "*",
            moves,
            startFen: hd.FEN || null,
            eco: hd.ECO || op && op.eco || "",
            opening: hd.Opening || op && op.name || "",
            timeControl: hd.TimeControl || "-",
            tcLabel: hd.TimeControl || "",
            event: hd.Event || "",
            site: hd.Site || "",
            userColor: hd.White === me ? "w" : hd.Black === me ? "b" : null,
            source: "import",
            termination: hd.Termination || ""
          });
          ok++;
        } catch {
          bad++;
        }
      }
      store.games.sort((a, b) => b.date - a.date);
      await store.saveGames();
      toast(`${ok} partie${ok > 1 ? "s" : ""} import\xE9e${ok > 1 ? "s" : ""}${bad ? ` \xB7 ${bad} illisible${bad > 1 ? "s" : ""}` : ""}`);
      render4();
    };
    const fileExport = async () => {
      const list = filtered();
      if (!list.length) {
        toast("Aucune partie \xE0 exporter.");
        return;
      }
      const okk = await api.savePGN(list.map(gameToPgn).join("\n"), `mes-parties-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.pgn`);
      if (okk) toast(`${list.length} partie${list.length > 1 ? "s" : ""} export\xE9e${list.length > 1 ? "s" : ""}`);
    };
    function outcome(g) {
      if (g.result === "1/2-1/2") return "d";
      if (!g.userColor || g.result === "*") return null;
      const win = g.result === "1-0" && g.userColor === "w" || g.result === "0-1" && g.userColor === "b";
      return win ? "w" : "l";
    }
    function filtered() {
      const t = q.trim().toLowerCase();
      return store.games.filter((g) => {
        if (fSrc !== "all" && (g.source || "jeu") !== fSrc) return false;
        if (fRes !== "all" && outcome(g) !== fRes) return false;
        if (!t) return true;
        return [g.white, g.black, g.opening, g.eco, g.event].some((x) => (x || "").toLowerCase().includes(t));
      });
    }
    const search = h("input", { type: "search", placeholder: "Joueur, ouverture, code ECO\u2026", "aria-label": "Rechercher une partie", style: { flex: "1", minWidth: "220px" }, oninput: (e) => {
      q = e.target.value;
      renderTable();
    } });
    const selRes = h(
      "select",
      { "aria-label": "Filtrer par r\xE9sultat", onchange: (e) => {
        fRes = e.target.value;
        renderTable();
      } },
      h("option", { value: "all" }, "Tous les r\xE9sultats"),
      h("option", { value: "w" }, "Gagn\xE9es"),
      h("option", { value: "l" }, "Perdues"),
      h("option", { value: "d" }, "Nulles")
    );
    const selSrc = h(
      "select",
      { "aria-label": "Filtrer par origine", onchange: (e) => {
        fSrc = e.target.value;
        renderTable();
      } },
      h("option", { value: "all" }, "Toutes les parties"),
      h("option", { value: "jeu" }, "Contre l'ordinateur"),
      h("option", { value: "import" }, "Import\xE9es")
    );
    const tableBox = h("div", { class: "panel games-table", style: { flex: "1", overflow: "auto", minWidth: "0" } });
    const preview = h("aside", { class: "panel games-preview", style: { width: "340px", flex: "none", padding: "18px", display: "flex", flexDirection: "column", gap: "14px" } });
    let mini = null;
    view.append(
      h(
        "div",
        { style: { display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" } },
        h("div", {}, h("h1", {}, "Mes parties"), h("div", { class: "muted", style: { marginTop: "4px" } }, "Tes parties contre l'ordinateur sont enregistr\xE9es automatiquement.")),
        h(
          "div",
          { style: { display: "flex", gap: "10px" } },
          h("button", { class: "btn ghost", onclick: fileExport }, "Exporter en PGN"),
          h("button", { class: "btn primary", onclick: fileImport }, "Importer des parties (PGN)")
        )
      ),
      h("div", { style: { display: "flex", gap: "10px", flexWrap: "wrap" } }, search, selRes, selSrc),
      h("div", { class: "games-split", style: { display: "flex", gap: "20px", minHeight: "0", height: "calc(100vh - 220px)" } }, tableBox, preview)
    );
    function renderTable() {
      const list = filtered();
      if (!list.length) {
        tableBox.replaceChildren(h("div", { class: "empty" }, store.games.length ? "Aucune partie ne correspond \xE0 ta recherche." : "Pas encore de partie. Joue contre l'ordinateur ou importe un fichier PGN."));
        renderPreview(null);
        return;
      }
      if (!list.find((g) => g.id === sel)) sel = list[0].id;
      const rows = list.map((g) => {
        const o = outcome(g);
        return h(
          "tr",
          { class: "row" + (g.id === sel ? " sel" : ""), tabindex: 0, onclick: () => {
            sel = g.id;
            renderTable();
          }, onkeydown: (e) => {
            if (e.key === "Enter") {
              sel = g.id;
              renderTable();
            }
          } },
          h("td", { style: { color: "var(--muted)", whiteSpace: "nowrap", paddingLeft: "16px" } }, fmtDate(g.date)),
          h("td", {}, g.white),
          h("td", {}, g.black),
          h("td", { class: o === "w" ? "res-w" : o === "l" ? "res-l" : "res-d", style: { whiteSpace: "nowrap" } }, g.result === "1/2-1/2" ? "\xBD-\xBD" : g.result),
          h("td", {}, g.eco ? h("span", { class: "psub", style: { marginRight: "6px" } }, g.eco) : null, g.opening || "\u2014"),
          h("td", { class: "muted" }, Math.ceil(g.moves.length / 2)),
          h("td", {}, g.analysis && g.userColor ? `${g.analysis.stats[g.userColor].acc} %` : g.analysis ? "analys\xE9e" : "\u2014")
        );
      });
      tableBox.replaceChildren(h(
        "table",
        { class: "games" },
        h("thead", {}, h("tr", {}, ...["Date", "Blancs", "Noirs", "R\xE9s.", "Ouverture", "Coups", "Pr\xE9cision"].map((t, i) => h("th", { style: i === 0 ? { paddingLeft: "16px" } : {} }, t)))),
        h("tbody", {}, ...rows)
      ));
      renderPreview(store.game(sel));
    }
    function renderPreview(g) {
      if (mini) {
        mini.destroy();
        mini = null;
      }
      if (!g) {
        preview.replaceChildren(h("div", { class: "muted" }, "S\xE9lectionne une partie."));
        return;
      }
      const c = new Chess(g.startFen || void 0);
      for (const s of g.moves) {
        try {
          c.move(s);
        } catch {
          break;
        }
      }
      const holder = h("div", { style: { width: "304px", height: "304px" } });
      preview.replaceChildren(
        h("div", { class: "label" }, "Aper\xE7u \xB7 position finale"),
        holder,
        h(
          "div",
          {},
          h("div", { class: "pname" }, `${g.white} \u2013 ${g.black} \xB7 ${g.result === "1/2-1/2" ? "\xBD-\xBD" : g.result}`),
          h("div", { class: "psub", style: { marginTop: "2px" } }, [g.opening, `${Math.ceil(g.moves.length / 2)} coups`, g.tcLabel].filter(Boolean).join(" \xB7 "))
        ),
        h(
          "div",
          { style: { display: "flex", flexWrap: "wrap", gap: "6px" } },
          g.termination ? h("span", { class: "chip" }, g.termination) : null,
          g.analysis ? h("span", { class: "chip" }, "Analys\xE9e") : null,
          g.source === "import" ? h("span", { class: "chip" }, "Import\xE9e") : null
        ),
        h("div", { style: { flex: "1" } }),
        h("button", { class: "btn primary", onclick: () => nav.go("analyse", { gameId: g.id }) }, "Analyser cette partie"),
        h("button", { class: "btn ghost", onclick: () => nav.go("play", { fen: c.isGameOver() ? g.startFen || new Chess().fen() : c.fen() }) }, c.isGameOver() ? "Rejouer la position de d\xE9part" : "Rejouer depuis cette position"),
        h("button", { class: "btn danger small", onclick: async () => {
          if (!await confirmBox("Supprimer cette partie ?", `${g.white} \u2013 ${g.black}, ${fmtDate(g.date)}. Cette suppression est d\xE9finitive.`, "Supprimer", true)) return;
          store.games = store.games.filter((x) => x.id !== g.id);
          await store.saveGames();
          toast("Partie supprim\xE9e");
          renderTable();
        } }, "Supprimer")
      );
      mini = new Board(holder, { viewOnly: true, coordinates: false, orientation: g.userColor === "b" ? "black" : "white" });
      mini.set(c, {});
    }
    function render4() {
      renderTable();
    }
    render4();
    return { destroy() {
      if (mini) mini.destroy();
      view.remove();
    } };
  }

  // src/train.js
  var PUZZLES = null;
  var ENDGAMES = null;
  async function loadData() {
    if (!PUZZLES) PUZZLES = await (await fetch("data/puzzles.json")).json();
    if (!ENDGAMES) ENDGAMES = await (await fetch("data/endgames.json")).json();
  }
  var todayKey = () => (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  function trainView(root, params = {}) {
    let mode = params.mode || "puzzles";
    let destroyed = false;
    const T = store.training;
    const view = h("div", { class: "view train" });
    root.append(view);
    const modes = h("section", { class: "modes" });
    const center = h("div", { class: "board-col" });
    const banner = h("div", { class: "banner w" });
    const holder = h("div", { class: "board-holder" });
    const under = h("div", { style: { display: "flex", gap: "8px", justifyContent: "center", minHeight: "44px" } });
    center.append(banner, holder, under);
    const side = h("aside", { class: "side", style: { width: "320px" } });
    view.append(modes, center, side);
    let onUserMove = () => {
    };
    const board = new Board(holder, { onMove: (m) => onUserMove(m), coordinates: store.settings.coords });
    function renderModes() {
      const M2 = (id, t, d, disabled) => h("button", { class: "mode" + (mode === id ? " on" : ""), disabled, onclick: () => {
        mode = id;
        start4();
      } }, h("div", { class: "t" }, t), h("div", { class: "d" }, d));
      modes.replaceChildren(
        h("div", { class: "label", style: { padding: "4px 2px" } }, "Modes"),
        M2("puzzles", "Probl\xE8mes tactiques", `${PUZZLES.length} positions v\xE9rifi\xE9es`),
        M2("endgames", "Finales", `${ENDGAMES.length} finales essentielles`),
        M2("mistakes", "Mes erreurs", T.mistakes.length ? `${T.mistakes.length} position${T.mistakes.length > 1 ? "s" : ""} tir\xE9e${T.mistakes.length > 1 ? "s" : ""} de mes parties` : "Analyse une partie pour en ajouter"),
        M2("openings", "Mes ouvertures", "Prochaine version", true)
      );
    }
    function setBanner(kind, text) {
      banner.className = "banner " + kind;
      banner.replaceChildren(...[kind === "w" || kind === "b" ? h("span", { class: "dot " + kind }) : null, text].filter((x) => x !== null));
    }
    function statsPanel() {
      const today = (T.history || []).filter((x) => x.day === todayKey()).reduce((s, x) => s + x.delta, 0);
      return h(
        "section",
        { class: "panel", style: { padding: "18px", display: "grid", gridTemplateColumns: "repeat(3,minmax(0,1fr))", gap: "8px", textAlign: "center" } },
        h("div", {}, h("div", { class: "bignum" }, Math.round(T.rating).toLocaleString("fr-FR")), h("div", { class: "psub", style: { fontSize: "12px" } }, "Niveau probl\xE8mes")),
        h("div", {}, h("div", { class: "bignum", style: { color: today >= 0 ? "var(--good)" : "var(--bad)" } }, (today >= 0 ? "+" : "\u2212") + Math.abs(Math.round(today))), h("div", { class: "psub", style: { fontSize: "12px" } }, "Aujourd'hui")),
        h("div", {}, h("div", { class: "bignum", style: { color: "var(--accent)" } }, T.streak || 0), h("div", { class: "psub", style: { fontSize: "12px" } }, "R\xE9ussis d'affil\xE9e"))
      );
    }
    function weakPanel() {
      const rows = Object.entries(T.themes || {}).filter(([, v]) => v.tried >= 3).map(([k, v]) => [k, Math.round(v.ok / v.tried * 100), v.tried]).sort((a, b) => a[1] - b[1]).slice(0, 4);
      const sec = h("section", { class: "panel", style: { padding: "18px", display: "flex", flexDirection: "column", gap: "10px" } }, h("div", { class: "label" }, "Mes points faibles"));
      if (!rows.length) sec.append(h("div", { class: "muted", style: { fontSize: "14px" } }, "Fais quelques probl\xE8mes : tes th\xE8mes les plus difficiles appara\xEEtront ici."));
      for (const [k, pct] of rows) sec.append(h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: "14px" } }, h("span", {}, k), h("span", { style: { color: pct < 50 ? "var(--bad)" : pct < 70 ? "var(--warn)" : "var(--good)" } }, `${pct} % r\xE9ussis`)));
      if (rows.length) sec.append(h("button", { class: "btn primary", style: { marginTop: "4px" }, onclick: () => {
        themeFilter = rows[0][0];
        nextPuzzle();
      } }, `S\xE9rie sp\xE9ciale : ${rows[0][0].toLowerCase()}`));
      return sec;
    }
    let P = null, step2 = 0, c = null, failed = false, finished = false, hintLvl = 0, themeFilter = null;
    function pickPuzzle() {
      let pool = PUZZLES.filter((p) => T.done[p.id] === void 0);
      if (themeFilter) {
        const f = pool.filter((p) => p.themes.includes(themeFilter));
        if (f.length) pool = f;
        else themeFilter = null;
      }
      if (!pool.length) pool = PUZZLES.slice();
      pool.sort((a, b) => Math.abs(a.rating - T.rating) - Math.abs(b.rating - T.rating));
      const near = pool.slice(0, 12);
      return near[Math.floor(Math.random() * near.length)];
    }
    function nextPuzzle() {
      P = pickPuzzle();
      step2 = 0;
      failed = false;
      finished = false;
      hintLvl = 0;
      c = new Chess(P.fen);
      board.orientation(c.turn() === "w" ? "white" : "black");
      setBanner(c.turn(), P.mate ? `${c.turn() === "w" ? "Les blancs" : "Les noirs"} jouent et matent en ${P.mate} coup${P.mate > 1 ? "s" : ""}` : `${c.turn() === "w" ? "Les blancs" : "Les noirs"} jouent et gagnent`);
      board.set(c, { color: c.turn() === "w" ? "white" : "black" });
      onUserMove = puzzleMove;
      renderPuzzleSide();
      under.replaceChildren();
    }
    function renderPuzzleSide(msg) {
      const doneN = Object.keys(T.done).length;
      const sec = h(
        "section",
        { class: "panel", style: { padding: "18px", display: "flex", flexDirection: "column", gap: "12px" } },
        h("div", { class: "label" }, `Probl\xE8me \xB7 ${doneN} fait${doneN > 1 ? "s" : ""} sur ${PUZZLES.length}`),
        h("div", { class: "progress" }, h("div", { style: { width: `${doneN / PUZZLES.length * 100}%` } })),
        h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px" } }, ...(finished || failed ? P.themes : []).map((t) => h("span", { class: "chip" }, t)), h("span", { class: "chip" }, `Niveau \u2248 ${P.rating}`)),
        msg ? h("div", { style: { padding: "12px 14px", borderRadius: "10px", background: "var(--panel2)", fontSize: "14px", lineHeight: "1.5", color: "#d3d0c9" }, html: msg }) : null,
        finished ? h("button", { class: "btn primary", onclick: nextPuzzle }, "Probl\xE8me suivant") : h(
          "div",
          { style: { display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: "10px" } },
          h("button", { class: "btn", onclick: puzzleHint }, hintLvl === 0 ? "Indice" : "Indice suivant"),
          h("button", { class: "btn", onclick: showSolution }, "Voir la solution")
        ),
        themeFilter ? h("button", { class: "btn ghost small", onclick: () => {
          themeFilter = null;
          toast("S\xE9rie sp\xE9ciale termin\xE9e");
          nextPuzzle();
        } }, `Quitter la s\xE9rie \xAB ${themeFilter} \xBB`) : null
      );
      side.replaceChildren(statsPanel(), sec, weakPanel());
    }
    function record(ok) {
      if (T.done[P.id] !== void 0) return;
      const n = Object.keys(T.done).length;
      const K = n < 20 ? 40 : 24;
      const exp = 1 / (1 + Math.pow(10, (P.rating - T.rating) / 400));
      const delta = K * ((ok ? 1 : 0) - exp);
      T.rating = Math.max(400, T.rating + delta);
      T.done[P.id] = ok ? 1 : 0;
      T.streak = ok ? (T.streak || 0) + 1 : 0;
      T.history = (T.history || []).concat([{ day: todayKey(), delta, id: P.id }]).slice(-2e3);
      for (const t of P.themes) {
        const s = T.themes[t] || { tried: 0, ok: 0 };
        s.tried++;
        if (ok) s.ok++;
        T.themes[t] = s;
      }
      store.saveTraining();
    }
    function puzzleMove(m) {
      if (finished) return;
      let mv;
      try {
        mv = c.move(m);
      } catch {
        board.set(c, { color: turnColor() });
        return;
      }
      const uci = mv.from + mv.to + (mv.promotion || "");
      const expected = P.moves[step2];
      const last = step2 === P.moves.length - 1;
      if (uci === expected || last && c.isCheckmate()) {
        step2++;
        board.set(c, { lastMove: [mv.from, mv.to] });
        if (step2 >= P.moves.length) return success();
        setTimeout(() => {
          if (destroyed) return;
          const r = c.move(uciToMove(P.moves[step2]));
          step2++;
          board.set(c, { color: turnColor(), lastMove: [r.from, r.to] });
          renderPuzzleSide("Bien vu ! Continue.");
        }, 380);
      } else {
        c.undo();
        if (!failed) {
          failed = true;
          record(false);
        }
        setBanner("ko", "Ce n'est pas le bon coup. R\xE9essaie !");
        board.set(c, { color: turnColor() });
        renderPuzzleSide(`${sanFr(mv.san)} ne fonctionne pas ici.`);
      }
    }
    function turnColor() {
      return c.turn() === "w" ? "white" : "black";
    }
    function success() {
      finished = true;
      if (!failed) record(true);
      setBanner("ok", failed ? "R\xE9solu (apr\xE8s une erreur)" : "Bravo, probl\xE8me r\xE9solu !");
      renderPuzzleSide(solutionText());
    }
    function solutionText() {
      return `<b>Solution :</b> ${pvToFr(P.fen, P.moves, 12)}`;
    }
    function puzzleHint() {
      if (finished) return;
      hintLvl++;
      const exp = P.moves[step2];
      if (!failed && hintLvl === 1) {
      }
      if (hintLvl === 1) {
        const piece = c.get(exp.slice(0, 2));
        const names = { p: "un pion", n: "un cavalier", b: "un fou", r: "une tour", q: "la dame", k: "le roi" };
        board.shapes([{ orig: exp.slice(0, 2), brush: "yellow" }]);
        renderPuzzleSide(`<b>Indice :</b> c'est ${names[piece.type]} qui joue. ${P.themes[0] ? "Th\xE8me : " + P.themes[0].toLowerCase() + "." : ""}`);
      } else {
        board.shapes([arrow(exp, "yellow")]);
        renderPuzzleSide("<b>Indice :</b> la fl\xE8che montre le coup \xE0 jouer.");
      }
    }
    function showSolution() {
      if (finished) return;
      if (!failed) {
        failed = true;
        record(false);
      }
      finished = true;
      const play = () => {
        if (destroyed || step2 >= P.moves.length) {
          setBanner("ko", "Solution affich\xE9e");
          renderPuzzleSide(solutionText());
          return;
        }
        const r = c.move(uciToMove(P.moves[step2]));
        step2++;
        board.set(c, { lastMove: [r.from, r.to] });
        setTimeout(play, 650);
      };
      play();
    }
    let M = null;
    function nextMistake() {
      const list = T.mistakes;
      if (!list.length) {
        c = new Chess();
        board.set(c, {});
        setBanner("w", "Aucune position pour l'instant");
        side.replaceChildren(h(
          "section",
          { class: "panel", style: { padding: "20px", display: "flex", flexDirection: "column", gap: "12px", lineHeight: "1.5" } },
          h("h2", {}, "Mes erreurs"),
          h("div", { class: "muted" }, "Analyse une de tes parties puis clique sur \xAB Rejouer mes erreurs en exercices \xBB : les positions o\xF9 tu t'es tromp\xE9 arrivent ici."),
          h("button", { class: "btn primary", onclick: () => nav.go("games") }, "Choisir une partie")
        ));
        under.replaceChildren();
        return;
      }
      const pending = list.filter((m) => !m.solved);
      M = (pending.length ? pending : list)[0];
      finished = false;
      failed = false;
      c = new Chess(M.fen);
      board.orientation(c.turn() === "w" ? "white" : "black");
      setBanner(c.turn(), `${c.turn() === "w" ? "Les blancs" : "Les noirs"} jouent : trouve mieux que ${sanFr(M.played)}`);
      board.set(c, { color: turnColor() });
      onUserMove = mistakeMove;
      renderMistakeSide();
      under.replaceChildren();
    }
    function renderMistakeSide(msg) {
      const done = T.mistakes.filter((m) => m.solved).length;
      side.replaceChildren(h(
        "section",
        { class: "panel", style: { padding: "18px", display: "flex", flexDirection: "column", gap: "12px" } },
        h("div", { class: "label" }, `Mes erreurs \xB7 ${done} corrig\xE9e${done > 1 ? "s" : ""} sur ${T.mistakes.length}`),
        h("div", { class: "progress" }, h("div", { style: { width: `${done / T.mistakes.length * 100}%` } })),
        h("div", { class: "psub" }, `Partie du ${fmtDate(M.date)} contre ${M.opp} \xB7 tu avais jou\xE9 ${sanFr(M.played)} (${M.cls === "gaffe" ? "gaffe" : "erreur"})`),
        msg ? h("div", { style: { padding: "12px 14px", borderRadius: "10px", background: "var(--panel2)", fontSize: "14px", lineHeight: "1.5", color: "#d3d0c9" }, html: msg }) : null,
        finished ? h("button", { class: "btn primary", onclick: nextMistake }, "Position suivante") : h("button", { class: "btn", onclick: () => {
          finished = true;
          board.shapes([arrow(M.best, "green")]);
          renderMistakeSide(`<b>Le meilleur coup :</b> ${pvToFr(M.fen, [M.best], 1)}`);
        } }, "Voir le meilleur coup"),
        h("button", { class: "btn ghost small", onclick: () => nav.go("analyse", { gameId: M.gameId, ply: M.ply }) }, "Voir dans la partie"),
        h("button", { class: "btn ghost small", onclick: () => {
          T.mistakes = T.mistakes.filter((x) => x.id !== M.id);
          store.saveTraining();
          nextMistake();
          renderModes();
        } }, "Retirer cette position")
      ));
    }
    async function mistakeMove(m) {
      if (finished) return;
      let mv;
      try {
        mv = c.move(m);
      } catch {
        board.set(c, { color: turnColor() });
        return;
      }
      const uci = mv.from + mv.to + (mv.promotion || "");
      board.set(c, { lastMove: [mv.from, mv.to] });
      let ok = uci === M.best;
      if (!ok) {
        renderMistakeSide("Je v\xE9rifie ton coup\u2026");
        const before = await engines.analysis.search({ fen: M.fen, limit: { depth: 14 } });
        const after = await engines.analysis.search({ fen: c.fen(), limit: { depth: 14 } });
        if (destroyed || !before || !after || !before.lines.length) return;
        const sign = new Chess(M.fen).turn() === "w" ? 1 : -1;
        const wb = winPct(sign * toCp(whiteScore(before.lines[0].score, M.fen)));
        const wa = after.lines.length ? winPct(sign * toCp(whiteScore(after.lines[0].score, c.fen()))) : c.isCheckmate() ? 100 : 50;
        ok = wb - wa < 6;
      }
      if (ok) {
        finished = true;
        M.solved = true;
        store.saveTraining();
        setBanner("ok", "Bien vu, c'est nettement mieux !");
        renderMistakeSide(uci === M.best ? `${sanFr(mv.san)} est le meilleur coup.` : `${sanFr(mv.san)} convient. Le moteur pr\xE9f\xE9rait ${pvToFr(M.fen, [M.best], 1)}.`);
      } else {
        c.undo();
        setBanner("ko", "Pas encore\u2026 cherche un autre coup");
        board.set(c, { color: turnColor() });
        renderMistakeSide(`${sanFr(mv.san)} n'est pas meilleur que le coup jou\xE9 en partie.`);
      }
    }
    let E = null, eThinking = false, eUserMoves = 0;
    function endgameList() {
      c = new Chess(ENDGAMES[0].fen);
      board.set(c, {});
      setBanner("w", "Choisis une finale \xE0 travailler");
      under.replaceChildren();
      side.replaceChildren(h(
        "section",
        { class: "panel", style: { padding: "14px", display: "flex", flexDirection: "column", gap: "8px", maxHeight: "calc(100vh - 60px)", overflow: "auto" } },
        h("div", { class: "label", style: { padding: "4px" } }, "Finales"),
        ...ENDGAMES.map((e) => {
          const st = T.endgames[e.id];
          return h(
            "button",
            { class: "mode", onclick: () => startEndgame(e), onmouseenter: () => {
              const x = new Chess(e.fen);
              board.orientation(e.side === "w" ? "white" : "black");
              board.set(x, {});
            } },
            h("div", { class: "t", style: { display: "flex", justifyContent: "space-between", gap: "8px" } }, h("span", {}, e.title), st ? h("span", { style: { color: "var(--good)" } }, "\u2713") : null),
            h("div", { class: "d" }, `${e.goal === "win" ? "Gagner" : "Annuler"} \xB7 ${e.level}`)
          );
        })
      ));
    }
    function startEndgame(e) {
      E = e;
      finished = false;
      eUserMoves = 0;
      c = new Chess(e.fen);
      board.orientation(e.side === "w" ? "white" : "black");
      onUserMove = endgameMove;
      renderEndgameSide();
      syncEnd();
      if (c.turn() !== e.side) endgameEngine();
    }
    function syncEnd(last) {
      const mine = !finished && !eThinking && c.turn() === E.side;
      board.set(c, { color: mine ? E.side === "w" ? "white" : "black" : null, lastMove: last });
      setBanner(finished ? banner.className.includes("ok") ? "ok" : "ko" : E.side, finished ? banner.textContent : `${E.side === "w" ? "Blancs" : "Noirs"} \xB7 objectif : ${E.goal === "win" ? "gagner" : "faire nulle"}${E.goal === "draw" ? ` (tenir ${E.hold || 30} coups)` : ""}`);
    }
    function renderEndgameSide(msg) {
      side.replaceChildren(h(
        "section",
        { class: "panel", style: { padding: "18px", display: "flex", flexDirection: "column", gap: "12px", lineHeight: "1.5" } },
        h("div", { class: "label" }, `Finale \xB7 ${E.level}`),
        h("h2", {}, E.title),
        h("div", { style: { fontSize: "14px", color: "#d3d0c9" } }, E.desc),
        E.goal === "draw" ? h("div", { class: "psub" }, `Coups tenus : ${eUserMoves} / ${E.hold || 30}`) : h("div", { class: "psub" }, `Coups jou\xE9s : ${eUserMoves}`),
        msg ? h("div", { style: { padding: "12px 14px", borderRadius: "10px", background: "var(--panel2)", fontSize: "14px" }, html: msg }) : null,
        h(
          "div",
          { style: { display: "grid", gridTemplateColumns: "repeat(2,minmax(0,1fr))", gap: "10px" } },
          h("button", { class: "btn", onclick: () => startEndgame(E) }, "Recommencer"),
          h("button", { class: "btn", onclick: endgameList }, "Autres finales")
        )
      ));
    }
    function endgameMove(m) {
      if (finished || eThinking || c.turn() !== E.side) return;
      let mv;
      try {
        mv = c.move(m);
      } catch {
        syncEnd();
        return;
      }
      eUserMoves++;
      syncEnd([mv.from, mv.to]);
      if (endCheck()) return;
      endgameEngine();
    }
    async function endgameEngine() {
      eThinking = true;
      syncEnd();
      const r = await engines.play.search({ fen: c.fen(), limit: { movetime: 500 }, options: LEVELS[11].opts });
      eThinking = false;
      if (destroyed || !E || finished || !r || r.cancelled || !r.bestmove) return;
      const mv = c.move(uciToMove(r.bestmove));
      syncEnd([mv.from, mv.to]);
      renderEndgameSide();
      endCheck();
    }
    function endCheck() {
      const over = c.isGameOver();
      let ok = null, why = "";
      if (over) {
        if (c.isCheckmate()) {
          ok = c.turn() !== E.side && E.goal === "win";
          why = "\xC9chec et mat";
          if (c.turn() === E.side) ok = false;
        } else {
          ok = E.goal === "draw";
          why = c.isStalemate() ? "Pat" : c.isInsufficientMaterial() ? "Mat\xE9riel insuffisant" : c.isThreefoldRepetition() ? "R\xE9p\xE9tition" : "R\xE8gle des 50 coups";
        }
      } else if (E.goal === "draw" && eUserMoves >= (E.hold || 30)) {
        const m = material(c.fen());
        const mine = E.side === "w" ? m.w : m.b;
        const his = E.side === "w" ? m.b : m.w;
        ok = his <= mine + 2;
        why = ok ? `${E.hold || 30} coups tenus` : "L'adversaire a pris l'avantage d\xE9cisif";
      } else if (E.goal === "win" && eUserMoves >= (E.maxMoves || 60)) {
        ok = false;
        why = "Trop de coups";
      }
      if (ok === null) return false;
      finished = true;
      if (ok) {
        T.endgames[E.id] = Date.now();
        store.saveTraining();
      }
      banner.className = "banner " + (ok ? "ok" : "ko");
      banner.textContent = ok ? `R\xE9ussi ! ${why}` : `Rat\xE9 : ${why}. Recommence !`;
      syncEnd();
      renderEndgameSide(ok ? "Objectif atteint. Bravo !" : "Objectif non atteint. Clique sur \xAB Recommencer \xBB.");
      renderModes();
      return true;
    }
    function start4() {
      engines.play.cancel();
      engines.analysis.cancel();
      renderModes();
      board.shapes([]);
      if (mode === "puzzles") nextPuzzle();
      else if (mode === "mistakes") nextMistake();
      else if (mode === "endgames") endgameList();
    }
    const onResize = () => board.cg.redrawAll();
    window.addEventListener("resize", onResize);
    loadData().then(() => {
      if (!destroyed) start4();
    });
    return { destroy() {
      destroyed = true;
      engines.play.cancel();
      engines.analysis.cancel();
      window.removeEventListener("resize", onResize);
      board.destroy();
      view.remove();
    } };
  }

  // src/app.js
  var current = null;
  var currentRoute = null;
  var ROUTES = { play: playView, analyse: analyseView, games: gamesView, train: trainView, settings: settingsView };
  function go(route, params = {}) {
    if (current && current.destroy) current.destroy();
    const root = document.getElementById("view");
    root.replaceChildren();
    root.scrollTop = 0;
    currentRoute = route;
    $$(".nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.route === route);
      if (b.dataset.route === route) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    current = ROUTES[route](root, params) || null;
  }
  nav.go = go;
  function applyLook() {
    document.body.classList.remove("theme-vert", "theme-bleu");
    if (store.settings.theme === "vert") document.body.classList.add("theme-vert");
    if (store.settings.theme === "bleu") document.body.classList.add("theme-bleu");
    document.body.classList.toggle("no-coords", !store.settings.coords);
  }
  function settingsView(root) {
    const s = store.settings;
    const name = h("input", { type: "text", value: s.name, "aria-label": "Ton nom", style: { width: "100%" } });
    const theme = h(
      "select",
      { "aria-label": "Couleurs de l'\xE9chiquier" },
      ...[["bois", "Bois (par d\xE9faut)"], ["vert", "Vert tournoi"], ["bleu", "Bleu ardoise"]].map(([v, l]) => h("option", { value: v, selected: s.theme === v }, l))
    );
    const coords = h("input", { type: "checkbox", checked: s.coords });
    const save = async () => {
      const oldName = s.name;
      s.name = name.value.trim() || "Moi";
      s.theme = theme.value;
      s.coords = coords.checked;
      if (oldName !== s.name) {
        for (const g of store.games) {
          if (g.userColor === "w" && g.white === oldName) g.white = s.name;
          if (g.userColor === "b" && g.black === oldName) g.black = s.name;
        }
        await store.saveGames();
      }
      await store.saveSettings();
      applyLook();
      toast("R\xE9glages enregistr\xE9s");
    };
    const reset = async () => {
      if (!await confirmBox("Remettre l'entra\xEEnement \xE0 z\xE9ro ?", "Ton niveau de probl\xE8mes, tes statistiques et ta liste \xAB Mes erreurs \xBB seront effac\xE9s. Tes parties sont conserv\xE9es.", "Remettre \xE0 z\xE9ro", true)) return;
      store.training = { rating: 1200, history: [], themes: {}, done: {}, mistakes: [], endgames: {}, streak: 0 };
      await store.saveTraining();
      toast("Entra\xEEnement remis \xE0 z\xE9ro");
    };
    const view = h(
      "div",
      { class: "view", style: { justifyContent: "flex-start" } },
      h(
        "div",
        { style: { maxWidth: "640px", width: "100%", display: "flex", flexDirection: "column", gap: "18px" } },
        h("h1", {}, "R\xE9glages"),
        h(
          "section",
          { class: "panel", style: { padding: "20px", display: "flex", flexDirection: "column", gap: "18px" } },
          h("div", { class: "field" }, h("div", { class: "label" }, "Ton nom (utilis\xE9 dans les parties)"), name),
          h("div", { class: "field" }, h("div", { class: "label" }, "Couleurs de l'\xE9chiquier"), theme),
          h("label", { class: "check" }, coords, "Afficher les coordonn\xE9es (a-h, 1-8)"),
          h("div", {}, h("button", { class: "btn primary", onclick: save }, "Enregistrer"))
        ),
        h(
          "section",
          { class: "panel", style: { padding: "20px", display: "flex", flexDirection: "column", gap: "12px" } },
          h("div", { class: "label" }, "Entra\xEEnement"),
          h("div", { class: "muted" }, `Niveau probl\xE8mes : ${Math.round(store.training.rating)} \xB7 ${Object.keys(store.training.done).length} probl\xE8mes faits`),
          h("div", {}, h("button", { class: "btn danger", onclick: reset }, "Remettre l'entra\xEEnement \xE0 z\xE9ro"))
        ),
        h(
          "section",
          { class: "panel", style: { padding: "20px", display: "flex", flexDirection: "column", gap: "8px", lineHeight: "1.5" } },
          h("div", { class: "label" }, "\xC0 propos"),
          h("div", {}, "\xC9chiquier 0.2.0 (b\xEAta) \u2014 logiciel d'\xE9checs personnel, fonctionne sans Internet."),
          h(
            "div",
            { class: "muted", style: { fontSize: "13px" } },
            "Moteur Stockfish 16 (licence GPL v3, stockfishchess.org) en WebAssembly via stockfish.js. \xC9chiquier interactif chessground (GPL v3, lichess.org). R\xE8gles chess.js (licence BSD). Noms d'ouvertures : base lichess chess-openings (domaine public, CC0). Pi\xE8ces \xAB cburnett \xBB (licence GPL v2+). Probl\xE8mes tactiques g\xE9n\xE9r\xE9s et v\xE9rifi\xE9s avec Stockfish."
          )
        )
      )
    );
    root.append(view);
    return { destroy() {
      view.remove();
    } };
  }
  async function boot() {
    await store.load();
    try {
      const r = await fetch("data/openings.json");
      setOpenings(await r.json());
    } catch (e) {
      console.warn("Ouvertures indisponibles", e);
    }
    applyLook();
    $$(".nav-item").forEach((b) => b.addEventListener("click", () => go(b.dataset.route)));
    go("play");
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {
    });
  }
  boot();
})();
/*! Bundled license information:

chess.js/dist/esm/chess.js:
  (**
   * @license
   * Copyright (c) 2025, Jeff Hlywa (jhlywa@gmail.com)
   * All rights reserved.
   *
   * Redistribution and use in source and binary forms, with or without
   * modification, are permitted provided that the following conditions are met:
   *
   * 1. Redistributions of source code must retain the above copyright notice,
   *    this list of conditions and the following disclaimer.
   * 2. Redistributions in binary form must reproduce the above copyright notice,
   *    this list of conditions and the following disclaimer in the documentation
   *    and/or other materials provided with the distribution.
   *
   * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
   * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
   * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
   * ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
   * LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
   * CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
   * SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
   * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
   * CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
   * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
   * POSSIBILITY OF SUCH DAMAGE.
   *)
*/
