/* bracket_builder.js
   =================
   The Bracket Builder page: anyone types in a 76-team seed list (automatic bids marked) and
   gets it bracketed by the NCAA's principles, drawn like My Bracket's "Show bracket" picture.

   Loaded by index.html only when the page opens. Three parts:
     BB.engine  -- a port of build_ncaa_bracket.py (the Bracketer class and the Opening Round
                   sites). Same rules, same search order, same notes: given the projected field
                   it builds the same bracket as the Python (checked when this was written).
                   A rule changed there has to change here too.
     BB.render  -- a port of render_ncaa_bracket.py's render_svg (the picture)
     the page   -- the team search, the seed list, the checks and the Build button
   Data: data/<season>/bracket_setup.json (build_ncaa_bracket.py --site): the season's sites,
   dates, every team's distances and the meetings between teams. */
(function(root) {
"use strict";

/* ================================================================ engine */
var POD_OF = {};
[[1, [1, 16, 8, 9]], [4, [4, 13, 5, 12]], [3, [3, 14, 6, 11]], [2, [2, 15, 7, 10]]].forEach(function(g) {
  g[1].forEach(function(s) { POD_OF[s] = g[0]; });
});
var HALF = { 1: "top", 4: "top", 3: "bottom", 2: "bottom" };
var BRACKET_ORDER = [1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15];
var ROUND_NAMES = { 0: "Opening Round", 1: "first round", 2: "second round", 3: "regional semifinal",
                    4: "regional final", 5: "Final Four" };
var TIME_LIMIT = 15000;   /* ms for the whole search (the Python allows 120 s; it takes well under 1) */

function BracketError(msg) { this.message = msg; }

function permutations(arr) {           /* itertools.permutations order */
  var out = [];
  (function rec(prefix, rest) {
    if (!rest.length) { out.push(prefix); return; }
    for (var i = 0; i < rest.length; i++)
      rec(prefix.concat([rest[i]]), rest.slice(0, i).concat(rest.slice(i + 1)));
  })([], arr);
  return out;
}
function combinations(n, k) {          /* itertools.combinations(range(n), k) order */
  var out = [];
  (function rec(start, pick) {
    if (pick.length === k) { out.push(pick); return; }
    for (var i = start; i < n; i++) rec(i + 1, pick.concat([i]));
  })(0, []);
  return out;
}
function pairKey(a, b) { return a < b ? a + "|" + b : b + "|" + a; }
/* Python's tuple ordering, for arrays of numbers / strings / arrays */
function cmpTuple(a, b) {
  for (var i = 0; i < Math.min(a.length, b.length); i++) {
    var x = a[i], y = b[i], c;
    if (Array.isArray(x)) c = cmpTuple(x, y);
    else c = x < y ? -1 : x > y ? 1 : 0;
    if (c) return c;
  }
  return a.length - b.length;
}
function sum(arr) { var s = 0; for (var i = 0; i < arr.length; i++) s += arr[i]; return s; }

/* the setup file -> {cfg, dist: {or|site|region: {code: {place: miles}}}, meetings, nonconf} */
function loadSetup(S) {
  var dist = { or: {}, site: {}, region: {} }, kinds = ["or", "site", "region"];
  Object.keys(S.dist).forEach(function(a) {
    var row = S.dist[a], k = 0;
    kinds.forEach(function(kind) {
      var m = {}, any = false;
      S.dist_cols[kind].forEach(function(place) {
        var v = row[k++];
        if (v != null) { m[place] = v; any = true; }
      });
      if (any) dist[kind][a] = m;
    });
  });
  var bans = {};
  (S.bans || []).forEach(function(b) { bans[b.join("\u0001")] = 1; });
  var nonconf = {};
  (S.nonconf || []).forEach(function(p) { nonconf[p] = 1; });
  var regions = {}, regs = [];
  Object.keys(S.regions).forEach(function(r) { regions[r] = S.regions[r]; regs.push(r); });
  return { regions: regions, regs: regs, sites: S.sites, siteList: Object.keys(S.sites), orSites: S.or_sites,
           bans: bans, dates: S.dates, dist: dist, meetings: S.meet || {}, nonconf: nonconf, season: S.season };
}

function meetRound(ra, sa, rb, sb) {
  if (ra !== rb) return 5;
  if (sa === sb) return 0;
  if (sa + sb === 17) return 1;
  if (POD_OF[sa] === POD_OF[sb]) return 2;
  if (HALF[POD_OF[sa]] === HALF[POD_OF[sb]]) return 3;
  return 4;
}
function requiredRound(m) { return m >= 3 ? 4 : m === 2 ? 3 : 2; }

/* field: [{team_abbr, conference, proj_seed (line), playin ("al"/"aq"/null), playin_opp}] in
   true seed order */
function Bracketer(field, setup, closerRule) {
  var self = this;
  this.closerRule = !!closerRule;
  this.S = setup;
  this.field = field;
  this.t = {}; this.true_ = {}; this.conf = {};
  field.forEach(function(t, i) { self.t[t.team_abbr] = t; self.true_[t.team_abbr] = i + 1; self.conf[t.team_abbr] = t.conference; });
  this.dist = setup.dist;
  var nConf = {}, alConf = {};
  field.forEach(function(t) { nConf[t.conference] = (nConf[t.conference] || 0) + 1; });
  field.forEach(function(t) { if (t.playin === "al") alConf[t.conference] = (alConf[t.conference] || 0) + 1; });
  this.relaxable = {};
  Object.keys(nConf).forEach(function(c) { if (nConf[c] >= 9) self.relaxable[c] = 1; });
  Object.keys(alConf).forEach(function(c) { if (alConf[c] >= 2) self.relaxable[c] = 1; });
  this.notes = [];
  var missing = field.map(function(t) { return t.team_abbr; }).filter(function(a) { return !self.dist.site[a] || !self.dist.region[a]; });
  if (missing.length) throw new BracketError("no site distances for " + missing.join(", "));
  this.deadline = Date.now() + TIME_LIMIT;
  this.moved = {};
}
var BP = Bracketer.prototype;
BP.banned = function(a, kind, place) { return !!this.S.bans[[a, kind, place].join("\u0001")]; };
BP.meetings = function(a, b) { return this.S.meetings[pairKey(a, b)] || 0; };
BP.regionSite = function(r) { return this.S.regions[r][0]; };
BP.regionDay = function(r) { return this.S.regions[r][1]; };

/* lines 1-4 with their pod sites: a generator of top-16 placements, closest first */
BP.placeTop = function*() {
  var self = this, S = this.S, dist = this.dist, regs = S.regs;
  var lines = [1, 2, 3, 4].map(function(s) { return self.field.filter(function(t) { return t.proj_seed === s; }).map(function(t) { return t.team_abbr; }); });
  lines.forEach(function(l, i) { if (l.length !== 4) throw new BracketError("seed line " + (i + 1) + " has " + l.length + " teams"); });
  var order = [];
  lines.forEach(function(l, i) { l.forEach(function(a) { order.push([a, i + 1]); }); });
  var seedOf = {};
  order.forEach(function(o) { seedOf[o[0]] = o[1]; });
  var confFirst4 = {}, confOrder = [];
  order.forEach(function(o) {
    var c = self.conf[o[0]];
    if (!confFirst4[c]) { confFirst4[c] = []; confOrder.push(c); }
    if (confFirst4[c].length < 4) confFirst4[c].push(o[0]);
  });
  var nTop = {};
  confOrder.forEach(function(c) { nTop[c] = order.filter(function(o) { return self.conf[o[0]] === c; }).length; });
  var sep = {};
  confOrder.forEach(function(c) { if (nTop[c] < 5) confFirst4[c].forEach(function(a) { sep[a] = 1; }); });

  function options(a) {
    var out = [];
    regs.forEach(function(r) {
      S.siteList.forEach(function(site) {
        var day = S.sites[site];
        if (day !== self.regionDay(r) || self.banned(a, "site", site) || self.banned(a, "region", r)) return;
        if (dist.site[a][site] == null || dist.region[a][self.regionSite(r)] == null) return;
        out.push([[dist.site[a][site], dist.region[a][self.regionSite(r)]], r, site]);
      });
    });
    out.sort(function(x, y) { return cmpTuple(x, y); });
    return out.map(function(x) { return [x[1], x[2]]; });
  }
  var opts = {};
  order.forEach(function(o) { opts[o[0]] = options(o[0]); });
  var assign = {}, assignOrder = [], used = {};
  S.siteList.forEach(function(s) { used[s] = 0; });
  var lowUnits = {};
  for (var L = 5; L <= 16; L++)
    lowUnits[L] = self.unitsOf(self.field.filter(function(t) { return t.proj_seed === L; }).map(function(t) { return t.team_abbr; }));
  var perm4 = permutations([0, 1, 2, 3]);

  function unitFits(u, L, r, site, top) {
    for (var i = 0; i < u.length; i++) {
      var x = u[i];
      if (dist.site[x][site] == null || dist.region[x][self.regionSite(r)] == null) return false;
      if (self.banned(x, "site", site) || self.banned(x, "region", r)) return false;
      if (L === 17 - seedOf[top]) {
        var d = dist.site[x][site], dt = dist.site[top][site];
        if (d < 100 || (self.closerRule && d < dt)) return false;
      }
    }
    return true;
  }
  function lowerLinesOk(s) {
    var tops = order.filter(function(o) { return o[1] === s; }).map(function(o) { return [o[0], assign[o[0]]]; });
    for (var L = 5; L <= 16; L++) {
      if (POD_OF[L] !== s) continue;
      var units = lowUnits[L];
      var fits = units.map(function(u) { return tops.map(function(tp) { return unitFits(u, L, tp[1][0], tp[1][1], tp[0]); }); });
      var ok = perm4.some(function(p) { return p.every(function(j, i) { return fits[i][j]; }); });
      if (!ok) return false;
    }
    return true;
  }
  function* dfs(i) {
    if (i === order.length) {
      var tot = {};
      regs.forEach(function(r) { tot[r] = 0; });
      Object.keys(assign).forEach(function(a) { tot[assign[a][0]] += self.true_[a]; });
      var v = regs.map(function(r) { return tot[r]; });
      if (Math.max.apply(null, v) - Math.min.apply(null, v) <= 6) {
        var copy = {};
        assignOrder.forEach(function(a) { copy[a] = assign[a]; });
        yield copy;
      }
      return;
    }
    var a = order[i][0], s = order[i][1], conf = self.conf[a];
    var oa = opts[a];
    for (var k = 0; k < oa.length; k++) {
      var r = oa[k][0], site = oa[k][1];
      if (used[site] >= 2) continue;
      var clash = false;
      for (var j = 0; j < i; j++) if (order[j][1] === s && assign[order[j][0]][0] === r) { clash = true; break; }
      if (clash) continue;
      if (sep[a]) {
        var sc = false;
        for (var b in assign) if (sep[b] && assign[b][0] === r && self.conf[b] === conf) { sc = true; break; }
        if (sc) continue;
      }
      assign[a] = [r, site]; assignOrder.push(a);
      used[site] += 1;
      if (i + 1 === order.length || order[i + 1][1] !== s) {
        if (!lowerLinesOk(s)) {
          used[site] -= 1; delete assign[a]; assignOrder.pop();
          continue;
        }
      }
      yield* dfs(i + 1);
      used[site] -= 1; delete assign[a]; assignOrder.pop();
    }
  }
  var n = 0, it = dfs(0), nx;
  while (!(nx = it.next()).done) {
    if (Date.now() > self.deadline) throw new BracketError("no bracket within " + TIME_LIMIT / 1000 + " seconds");
    self.topRank = n++;
    self.setTop(order, nx.value);
    yield true;
  }
};

BP.setTop = function(order, assign) {
  var self = this, dist = this.dist;
  this.notes = [];
  this.slot = {}; this.podSite = {};
  var argmin = function(m) { var best = null; Object.keys(m).forEach(function(k) { if (best === null || m[k] < m[best]) best = k; }); return best; };
  order.forEach(function(o) {
    var a = o[0], s = o[1], r = assign[a][0], site = assign[a][1];
    self.slot[r + "|" + s] = [a];
    self.podSite[r + "|" + POD_OF[s]] = site;
    var nearSite = argmin(dist.site[a]), nearReg = argmin(dist.region[a]);
    if (site !== nearSite)
      self.notes.push(a + " (" + s + " seed, true seed " + self.true_[a] + ") at " + site + " (" + dist.site[a][site] +
                      " mi), not its closest site " + nearSite + " (" + dist.site[a][nearSite] + " mi)");
    if (self.regionSite(r) !== nearReg)
      self.notes.push(a + " (" + s + " seed, true seed " + self.true_[a] + ") in the " + r + " (" + self.regionSite(r) +
                      "), not its closest regional " + nearReg);
  });
};

BP.site = function(region, seed) { return this.podSite[region + "|" + POD_OF[seed]]; };

BP.violations = function(unit, region, seed, placed, relaxConf) {
  var self = this, dist = this.dist, bad = [], soft = [];
  var site = this.site(region, seed);
  unit.forEach(function(a) {
    if (dist.site[a][site] == null || dist.region[a][self.regionSite(region)] == null)
      bad.push(a + " has no " + site + " / " + self.regionSite(region) + " distance (doesn't play on those days)");
    if (self.banned(a, "site", site) || self.banned(a, "region", region))
      bad.push(a + " can't play at " + (self.banned(a, "site", site) ? site : region));
  });
  var others = placed.entries();
  if (unit.length === 2) others = others.concat([[unit[1], [region, seed]]]);
  unit.forEach(function(a) {
    others.forEach(function(e) {
      var b = e[0], rb = e[1][0], sb = e[1][1];
      if (b === a || region !== rb) return;
      var rnd = meetRound(region, seed, rb, sb);
      if (self.conf[a] === self.conf[b]) {
        var m = self.meetings(a, b), need = requiredRound(m);
        var msg = a + "-" + b + " (" + self.conf[a] + ", met " + m + "x) would meet in the " + ROUND_NAMES[rnd];
        if (rnd < need && !(relaxConf && self.relaxable[self.conf[a]])) bad.push(msg);
        else if (rnd < need) soft.push([1000 * (need - rnd), msg]);
        else if (rnd <= 2) soft.push([1, a + "-" + b + " (" + self.conf[a] + ") could meet in the " + ROUND_NAMES[rnd]]);
      } else if (rnd <= 1 && self.S.nonconf[pairKey(a, b)]) {
        soft.push([1, a + "-" + b + " non-conference rematch in the " + ROUND_NAMES[rnd]]);
      }
    });
  });
  if (seed >= 13) {
    var top = this.slot[region + "|" + (17 - seed)][0];
    unit.forEach(function(a) {
      var d = dist.site[a][site] != null ? dist.site[a][site] : 99999, dt = dist.site[top][site];
      if (d < 100 || (self.closerRule && d < dt)) bad.push(a + " " + d + " mi from " + site + " vs " + top + " " + dt + " mi (home-crowd)");
    });
  }
  return [bad, soft];
};

BP.unitsOf = function(codes) {
  var self = this, seen = {}, units = [], inCodes = {};
  codes.forEach(function(a) { inCodes[a] = 1; });
  codes.forEach(function(a) {
    if (seen[a]) return;
    var opp = self.t[a].playin_opp;
    if (self.t[a].playin && inCodes[opp]) { units.push([a, opp]); seen[a] = seen[opp] = 1; }
    else { units.push([a]); seen[a] = 1; }
  });
  var minTrue = function(u) { return Math.min.apply(null, u.map(function(x) { return self.true_[x]; })); };
  return units.sort(function(x, y) { return ((x.length === 1) - (y.length === 1)) || (minTrue(x) - minTrue(y)); });
};

/* an insertion-ordered map of code -> [region, seed] (Python dict semantics) */
function Placed() { this.k = []; this.v = {}; }
Placed.prototype.set = function(a, val) { if (!(a in this.v)) this.k.push(a); this.v[a] = val; };
Placed.prototype.del = function(a) { delete this.v[a]; var i = this.k.lastIndexOf(a); if (i >= 0) this.k.splice(i, 1); };
Placed.prototype.entries = function() { var v = this.v; return this.k.map(function(a) { return [a, v[a]]; }); };

BP.placeRest = function(relaxConf, lines, nodeLimit) {
  var self = this, S = this.S, dist = this.dist;
  var placed = new Placed();
  Object.keys(this.slot).forEach(function(k) { var p = k.split("|"); placed.set(self.slot[k][0], [p[0], +p[1]]); });
  var regs = S.regs, perms = permutations(regs);
  var orDay = { Thu: 0, Fri: 0 }, result = {}, nodes = 0;
  var lineUnits = lines.map(function(l) { return [l[0], self.unitsOf(l[1])]; });
  lineUnits.forEach(function(lu) {
    if (lu[1].length !== 4) throw new BracketError("seed line " + lu[0] + " has " + lu[1].length + " slots");
  });
  function key(u, r, s) {
    var site = self.site(r, s);
    return [sum(u.map(function(a) { return dist.site[a][site] != null ? dist.site[a][site] : 99999; })) / u.length,
            sum(u.map(function(a) { var v = dist.region[a][self.regionSite(r)]; return v != null ? v : 99999; })) / u.length];
  }
  function legalCells(s, units) {
    var cells = {};
    units.forEach(function(u, i) { regs.forEach(function(r) { cells[i + "|" + r] = self.violations(u, r, s, placed, relaxConf); }); });
    return cells;
  }
  function lineOk(s, units) {
    var cells = legalCells(s, units);
    return perms.some(function(p) { return p.every(function(r, i) { return !cells[i + "|" + r][0].length; }); });
  }
  if (!lineUnits.every(function(lu) { return lineOk(lu[0], lu[1]); })) return null;
  var lineIndex = {};
  lineUnits.forEach(function(lu, i) { lineIndex[lu[0]] = i; });
  function bestSoft(li2) {
    var s2 = lineUnits[li2][0], units2 = lineUnits[li2][1], cells2 = legalCells(s2, units2), best = null;
    perms.forEach(function(p2) {
      if (p2.some(function(r, i) { return cells2[i + "|" + r][0].length; })) return;
      var v = 0;
      p2.forEach(function(r, i) { cells2[i + "|" + r][1].forEach(function(w) { v += w[0]; }); });
      if (best === null || v < best) best = v;
    });
    return best;
  }
  function dfs(li) {
    nodes += 1;
    if (nodes > nodeLimit) return false;
    if (Date.now() > self.deadline) throw new BracketError("no bracket within " + TIME_LIMIT / 1000 + " seconds");
    if (li === lineUnits.length) return true;
    var s = lineUnits[li][0], units = lineUnits[li][1];
    var cells = legalCells(s, units), opts = [];
    perms.forEach(function(p) {
      if (p.some(function(r, i) { return cells[i + "|" + r][0].length; })) return;
      var nSoft = 0;
      p.forEach(function(r, i) { cells[i + "|" + r][1].forEach(function(w) { nSoft += w[0]; }); });
      var partner = lineIndex[17 - s];
      if (partner !== undefined && partner > li) {
        units.forEach(function(u, i) { u.forEach(function(a) { placed.set(a, [p[i], s]); }); });
        var la = bestSoft(partner);
        units.forEach(function(u) { u.forEach(function(a) { placed.del(a); }); });
        if (la === null) return;
        nSoft += la;
      }
      opts.push([[nSoft, units.map(function(u, i) { return key(u, p[i], s); })], p]);
    });
    opts.sort(function(x, y) { return cmpTuple(x[0], y[0]) || cmpTuple(x[1], y[1]); });
    for (var k = 0; k < opts.length; k++) {
      var p = opts[k][1];
      var ors = p.filter(function(r, i) { return units[i].length === 2; });
      ors.forEach(function(r) { orDay[self.regionDay(r)] += 1; });
      if (Math.max(orDay.Thu, orDay.Fri) <= 6) {
        units.forEach(function(u, i) { u.forEach(function(a) { placed.set(a, [p[i], s]); }); result[p[i] + "|" + s] = u.slice(); });
        if (lineUnits.slice(li + 1).every(function(lu) { return lineOk(lu[0], lu[1]); }) && dfs(li + 1)) return true;
        units.forEach(function(u, i) { u.forEach(function(a) { placed.del(a); }); delete result[p[i] + "|" + s]; });
      }
      ors.forEach(function(r) { orDay[self.regionDay(r)] -= 1; });
    }
    return false;
  }
  return dfs(0) ? result : null;
};

/* First-round pairings are fixed by seed line (a 6 always plays an 11, a 4 a 13), so if lines s and
   17-s can't be matched up without two same-conference teams meeting in the first round, no top-16
   placement can help: skip that pass rather than searching every one of them. */
BP.firstRoundOk = function(relaxConf, lines) {
  var self = this, byLine = {};
  for (var s = 1; s <= 4; s++) byLine[s] = this.field.filter(function(t) { return t.proj_seed === s; }).map(function(t) { return [t.team_abbr]; });
  lines.forEach(function(l) { byLine[l[0]] = self.unitsOf(l[1]); });
  var clash = function(u, v) {
    return u.some(function(a) { return v.some(function(b) {
      return self.conf[a] === self.conf[b] && !(relaxConf && self.relaxable[self.conf[a]]); }); });
  };
  for (s = 1; s <= 8; s++) {
    var A = byLine[s], B = byLine[17 - s];
    if (!A || !B || A.length !== 4 || B.length !== 4) continue;
    var ok = permutations([0, 1, 2, 3]).some(function(p) { return p.every(function(j, i) { return !clash(A[i], B[j]); }); });
    if (!ok) return false;
  }
  return true;
};

BP.build = function(maxTop) {
  var self = this;
  maxTop = maxTop || 3000;
  var base = {};
  for (var s = 5; s <= 16; s++) base[s] = this.field.filter(function(t) { return t.proj_seed === s; }).map(function(t) { return t.team_abbr; });
  var baseLines = function(b) { return Object.keys(b).map(Number).sort(function(x, y) { return x - y; }).map(function(k) { return [k, b[k]]; }); };
  var attempts = [[false, "all rules"], [true, "conference rules relaxed for eligible leagues"]];
  for (var ai = 0; ai < attempts.length; ai++) {
    var relax = attempts[ai][0], label = attempts[ai][1];
    if (!this.firstRoundOk(relax, baseLines(base))) continue;
    var n = 0, it = this.placeTop();
    while (!it.next().done) {
      if (n++ >= maxTop) break;
      var res = this.placeRest(relax, baseLines(base), 3000);
      if (res) {
        if (relax) this.notes.push("Lines 5-16 needed relaxing: " + label);
        if (this.topRank) this.notes.push("Top-16 placement: " + this.topRank + " closer placements were passed over " +
                                          "because lines 5-16 couldn't then be bracketed (mostly home-crowd)");
        Object.keys(res).forEach(function(k) { self.slot[k] = res[k]; });
        return;
      }
    }
  }
  var first = this.placeTop().next();
  if (first.done) throw new BracketError("the top four seed lines can't be placed by the rules");
  var swaps = [];
  for (s = 5; s < 16; s++) {
    this.unitsOf(base[s]).forEach(function(ua) {
      self.unitsOf(base[s + 1]).forEach(function(ub) { if (ua.length === ub.length) swaps.push([ua.length, s, ua, ub]); });
    });
  }
  swaps.sort(function(x, y) { return x[0] - y[0] || x[1] - y[1]; });   /* stable, like Python's sort on (len, s) */
  for (ai = 0; ai < attempts.length; ai++) {
    relax = attempts[ai][0]; label = attempts[ai][1];
    for (var k = 0; k < swaps.length; k++) {
      var sw = swaps[k], ls = sw[1], ua = sw[2], ub = sw[3], trial = {};
      Object.keys(base).forEach(function(kk) { trial[kk] = base[kk].filter(function(x) { return ua.indexOf(x) < 0 && ub.indexOf(x) < 0; }); });
      trial[ls] = trial[ls].concat(ub);
      trial[ls + 1] = trial[ls + 1].concat(ua);
      if (!this.firstRoundOk(relax, baseLines(trial))) continue;
      res = this.placeRest(relax, baseLines(trial), 5000);
      if (res) {
        this.notes.push("Seed-line move: " + ua.join("/") + " " + ls + " -> " + (ls + 1) + ", " + ub.join("/") + " " + (ls + 1) + " -> " + ls + " (" + label + ")");
        Object.keys(res).forEach(function(kk) { self.slot[kk] = res[kk]; });
        ua.forEach(function(a) { self.moved[a] = ls + 1; });
        ub.forEach(function(b) { self.moved[b] = ls; });
        return;
      }
    }
  }
  throw new BracketError("no bracket meets the principles, even with seed-line moves");
};

BP.openingRound = function() {
  var self = this, S = this.S, dist = this.dist, games = [];
  Object.keys(this.slot).forEach(function(k) {
    var u = self.slot[k], p = k.split("|"), r = p[0], s = +p[1];
    if (u.length === 2)
      games.push({ region: r, seed: s, teams: u, day: self.regionDay(r) === "Thu" ? "Tue" : "Wed",
                   type: self.t[u[0]].playin === "al" ? "al" : "aq", first_round_site: self.site(r, s) });
  });
  var minTrue = function(g) { return Math.min.apply(null, g.teams.map(function(a) { return self.true_[a]; })); };
  games.sort(function(a, b) { return minTrue(a) - minTrue(b); });
  var orS = S.orSites, perSite = Math.floor(games.length / orS.length);
  var cost = function(g, site) { return sum(g.teams.map(function(a) { var v = (dist.or[a] || {})[site]; return v != null ? v : 99999; })); };
  var byDay = { Tue: games.filter(function(g) { return g.day === "Tue"; }), Wed: games.filter(function(g) { return g.day === "Wed"; }) };
  var cT = combinations(byDay.Tue.length, Math.floor(byDay.Tue.length / 2)), cW = combinations(byDay.Wed.length, Math.floor(byDay.Wed.length / 2));
  var best = null;
  cT.forEach(function(pt) {
    cW.forEach(function(pw) {
      var siteOf = new Map();
      [["Tue", pt], ["Wed", pw]].forEach(function(dp) {
        byDay[dp[0]].forEach(function(g, i) { siteOf.set(g, dp[1].indexOf(i) >= 0 ? orS[0] : orS[1]); });
      });
      for (var si = 0; si < orS.length; si++)
        for (var ti = 0; ti < 2; ti++) {
          var ty = ["al", "aq"][ti];
          if (games.filter(function(g) { return siteOf.get(g) === orS[si] && g.type === ty; }).length !== Math.floor(perSite / 2)) return;
        }
      var total = sum(games.map(function(g) { return cost(g, siteOf.get(g)); }));
      if (best === null || total < best[0]) best = [total, siteOf];
    });
  });
  if (best === null) {
    this.notes.push("Opening Round: couldn't split at-large / automatic-bid games evenly by site");
    var cap = {}, so = new Map();
    orS.forEach(function(site) { cap[site + "Tue"] = cap[site + "Wed"] = 0; });
    games.forEach(function(g) {
      var order = orS.slice().sort(function(x, y) { return cost(g, x) - cost(g, y); });
      for (var i = 0; i < order.length; i++) if (cap[order[i] + g.day] < 3) { cap[order[i] + g.day] += 1; so.set(g, order[i]); break; }
    });
    best = [0, so];
  }
  games.forEach(function(g) {
    g.site = best[1].get(g);
    var near = orS.reduce(function(m, x) { return cost(g, x) < cost(g, m) ? x : m; }, orS[0]);
    if (g.site !== near) self.notes.push("Opening Round " + g.teams.join("/") + " at " + g.site + " (closer: " + near + ")");
  });
  return games;
};

BP.toJson = function(games) {
  var self = this, S = this.S, one = {};
  Object.keys(this.slot).forEach(function(k) { if (k.split("|")[1] === "1") one[self.true_[self.slot[k][0]]] = k.split("|")[0]; });
  var regions = {};
  S.regs.forEach(function(r) { regions[r] = {}; BRACKET_ORDER.forEach(function(s) { regions[r][String(s)] = self.slot[r + "|" + s]; }); });
  var podSites = {};
  Object.keys(this.podSite).forEach(function(k) { podSites[k.replace("|", " ")] = self.podSite[k]; });
  return { season: S.season, built: new Date().toISOString().slice(0, 10),
           final_four: [[one[1], one[4]], [one[2], one[3]]], regions: regions,
           region_sites: S.regions, pod_sites: podSites, site_days: S.sites, dates: S.dates,
           true_seed: this.true_, opening_round: games, or_sites: S.orSites, notes: this.notes, moved: this.moved };
};

/* the whole build: field (true seed order) -> bracket JSON, or throws BracketError */
function buildBracket(field, setup) {
  var b = new Bracketer(field, setup);
  b.build();
  var games = b.openingRound();
  return b.toJson(games);
}

/* seed lines and Opening Round pairs from a seed list (bracket_format.seed_field):
   order = [{abbr, conf, aq}] best to worst -> same objects with line / playin / opp set */
function splitConfPairs(pairs) {
  pairs = pairs.map(function(p) { return p.slice(); });
  var same = function(p) { return p[0].conf && p[0].conf === p[1].conf; };
  for (var i = 0; i < pairs.length; i++) {
    if (!same(pairs[i])) continue;
    var js = [];
    for (var j = 0; j < pairs.length; j++) if (j !== i) js.push(j);
    js.sort(function(a, b) { return Math.abs(a - i) - Math.abs(b - i); });
    for (var jj = 0; jj < js.length; jj++) {
      var done = false;
      for (var kk = 0; kk < 2; kk++) {
        var k = [1, 0][kk], p = pairs[i].slice(), q = pairs[js[jj]].slice();
        var tmp = p[1]; p[1] = q[k]; q[k] = tmp;
        if (!same(p) && !same(q)) { pairs[i] = p; pairs[js[jj]] = q; done = true; break; }
      }
      if (done) break;
    }
  }
  return pairs;
}
function seedField(order, aqGames, alGames) {
  order.forEach(function(r, i) { r.idx = i; r.playin = null; r.opp = null; });
  var aqL = order.filter(function(r) { return r.aq; }), alL = order.filter(function(r) { return !r.aq; });
  var slots = [], paired = {};
  [["aq", aqL, 2 * aqGames], ["al", alL, 2 * alGames]].forEach(function(g) {
    if (g[1].length < g[2]) return;
    var low = g[1].slice(g[1].length - g[2]), pairs = [];
    for (var i = 0; i + 1 < low.length; i += 2) pairs.push([low[i], low[i + 1]]);
    splitConfPairs(pairs).forEach(function(p) {
      slots.push({ pos: Math.min(p[0].idx, p[1].idx), teams: p });
      p[0].playin = p[1].playin = g[0];
      p[0].opp = p[1]; p[1].opp = p[0];
      paired[p[0].abbr] = paired[p[1].abbr] = 1;
    });
  });
  order.forEach(function(r) { if (!paired[r.abbr]) slots.push({ pos: r.idx, teams: [r] }); });
  slots.sort(function(a, b) { return a.pos - b.pos; });
  slots.forEach(function(s, i) { s.teams.forEach(function(r) { r.line = Math.min(Math.floor(i / 4) + 1, 16); }); });
  return order;
}

/* ================================================================ render (render_ncaa_bracket.py) */
var INK = "#16202e", LINE = "#2a3340", DIM = "#6b7686", SEED_BG = "#e9edf3", ALT = "#f5f7fa";
var NAVY = "#0c1f44", ORANGE = "#e8742a", WHITE = "#ffffff";
var FONT = "'Segoe UI', Helvetica, Arial, sans-serif";
var M = 24, SLOT_W = 262, SLOT_H = 28, BOX_W = 108, BOX_H = 22, CG = 14, SEED_W = 28;
var SIDE_W = SLOT_W + 4 * (CG + BOX_W), CHAMP_W = 150, CENTER_W = 2 * (CG + BOX_W + 12) + CHAMP_W;
var W = 2 * M + 2 * SIDE_W + CENTER_W;
function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;"); }
function f1(x) { return (Math.round(x * 10) / 10).toFixed(1); }
function Svg() { this.parts = []; }
Svg.prototype.add = function(s) { this.parts.push(s); };
Svg.prototype.rect = function(x, y, w, h, fill, stroke, sw, rx) {
  var st = stroke ? ' stroke="' + stroke + '" stroke-width="' + (sw == null ? 1.2 : sw) + '"' : "";
  this.add('<rect x="' + f1(x) + '" y="' + f1(y) + '" width="' + f1(w) + '" height="' + f1(h) + '" rx="' + (rx || 0) + '" fill="' + (fill || "none") + '"' + st + '/>');
};
Svg.prototype.line = function(pts, stroke, sw) {
  var d = pts.map(function(p, i) { return (i ? "L" : "M") + f1(p[0]) + "," + f1(p[1]); }).join(" ");
  this.add('<path d="' + d + '" fill="none" stroke="' + (stroke || LINE) + '" stroke-width="' + (sw == null ? 1.2 : sw) + '"/>');
};
Svg.prototype.text = function(x, y, s, o) {
  o = o || {};
  var ls = o.spacing ? ' letter-spacing="' + o.spacing + '"' : "", it = o.italic ? ' font-style="italic"' : "";
  this.add('<text x="' + f1(x) + '" y="' + f1(y) + '" font-size="' + (o.size || 13) + '" font-weight="' + (o.weight || 400) + '" fill="' + (o.fill || INK) + '" ' +
           'text-anchor="' + (o.anchor || "start") + '"' + ls + it + '>' + esc(s) + '</text>');
};
Svg.prototype.image = function(href, x, y, s) {
  if (href) this.add('<image href="' + esc(href) + '" x="' + f1(x) + '" y="' + f1(y) + '" width="' + s + '" height="' + s + '" preserveAspectRatio="xMidYMid meet"/>');
};

/* br: the bracket JSON; o: {name(a), logo(a), isAuto(a), title, subtitle, right1, right2, outs: [[title, [codes]]], notes: [..]} */
function renderSvg(br, o) {
  var true_ = br.true_seed, dates = br.dates, name = o.name, logo = o.logo;
  var REGION_SITE = {};
  Object.keys(br.region_sites).forEach(function(r) { var v = br.region_sites[r]; REGION_SITE[r] = [v[0], dates.regionals[v[1]]]; });
  var POD_DATES = dates.pods, SITE_DAY = br.site_days, OR_DATES = dates.or;
  var regions = br.regions, podSite = br.pod_sites;
  var siteOf = function(r, s) { return podSite[r + " " + POD_OF[s]]; };
  var left = br.final_four[0], right = br.final_four[1];
  var svg = new Svg();
  var HEAD_H = 84;
  svg.rect(0, 0, W, HEAD_H, NAVY);
  svg.image(o.brand, M, 10, 64);
  svg.text(M + 78, 36, o.title, { size: 30, weight: 800, fill: WHITE, spacing: 1 });
  svg.text(M + 78, 64, o.subtitle, { size: 17, weight: 700, fill: ORANGE, spacing: 0.5 });
  svg.text(W - M, 36, o.right1, { size: 15, weight: 600, fill: WHITE, anchor: "end" });
  svg.text(W - M, 60, o.right2, { size: 13, fill: "#c9d2e3", anchor: "end" });

  var y = HEAD_H + 16;
  svg.text(W / 2, y + 12, "OPENING ROUND", { size: 15, weight: 800, anchor: "middle", spacing: 1.5 });
  svg.text(W / 2, y + 28, "Tuesday winners play Thursday \u00b7 Wednesday winners play Friday", { size: 11.5, fill: DIM, anchor: "middle" });
  y += 40;
  var OR_GAP = 10, half = (W - 2 * M - 30) / 2, ow = (half - 2 * OR_GAP) / 3, OH = 16 + 2 * 24 + 18;
  var games = br.opening_round;
  br.or_sites.forEach(function(site, k) {
    var x0 = M + k * (half + 30);
    svg.text(x0 + half / 2, y + 2, site.toUpperCase(), { size: 13, weight: 800, fill: ORANGE, anchor: "middle", spacing: 2 });
    ["Tue", "Wed"].forEach(function(day, d) {
      var gs = games.filter(function(g) { return g.site === site && g.day === day; })
                    .sort(function(a, b) { return a.seed - b.seed || (a.region < b.region ? -1 : a.region > b.region ? 1 : 0); });
      gs.forEach(function(g, j) {
        var gx = x0 + j * (ow + OR_GAP), gy = y + 10 + d * (OH + 8);
        var al = g.type === "al";
        svg.rect(gx, gy, ow, OH, WHITE, LINE);
        svg.rect(gx, gy, ow, 16, SEED_BG);
        svg.line([[gx, gy + 16], [gx + ow, gy + 16]]);
        svg.text(gx + 8, gy + 12, OR_DATES[day].toUpperCase(), { size: 10, weight: 700, spacing: 0.5 });
        svg.text(gx + ow - 8, gy + 12, g.seed + " SEEDS \u00b7 " + (al ? "AT-LARGE" : "AUTO BIDS"), { size: 10, weight: 700, fill: DIM, anchor: "end", spacing: 0.5 });
        g.teams.forEach(function(a, i) {
          var ty = gy + 16 + i * 24;
          if (i) svg.rect(gx + 1, ty, ow - 2, 24, ALT);
          svg.image(logo(a), gx + 8, ty + 3, 18);
          svg.text(gx + 32, ty + 17, name(a), { size: 13.5, weight: 600 });
          svg.text(gx + ow - 8, ty + 17, "#" + true_[a], { size: 10.5, fill: DIM, anchor: "end" });
        });
        var top = regions[g.region][String(17 - g.seed)][0];
        svg.line([[gx, gy + 64], [gx + ow, gy + 64]], "#d5dbe4", 1);
        svg.text(gx + 8, gy + 77, "\u2192 " + g.region + " " + g.seed + " vs. " + (17 - g.seed) + " " + name(top) + " \u00b7 " + g.first_round_site, { size: 10.5, fill: DIM });
      });
    });
  });
  y += 10 + 2 * (OH + 8) + 14;

  var heads = dates.rounds;
  var colX = [0, SLOT_W + CG, SLOT_W + CG + (BOX_W + CG), SLOT_W + CG + 2 * (BOX_W + CG), SLOT_W + CG + 3 * (BOX_W + CG)];
  var colW = [SLOT_W, BOX_W, BOX_W, BOX_W, BOX_W];
  svg.line([[M, y - 4], [W - M, y - 4]], "#d5dbe4", 1);
  [0, 1].forEach(function(side) {
    heads.forEach(function(h, k) {
      var cx = M + colX[k] + colW[k] / 2;
      if (side) cx = W - cx;
      svg.text(cx, y + 14, h[0], { size: 11.5, weight: 800, anchor: "middle", spacing: 0.8 });
      svg.text(cx, y + 28, h[1], { size: 10.5, fill: DIM, anchor: "middle" });
    });
  });
  svg.text(W / 2, y + 14, "CHAMPIONSHIP", { size: 11.5, weight: 800, anchor: "middle", spacing: 0.8 });
  svg.text(W / 2, y + 28, dates.championship, { size: 10.5, fill: DIM, anchor: "middle" });
  y += 40;

  var X = function(side, x, w) { return side === 0 ? M + x : W - M - x - w; };
  function drawSlot(side, x, sy, r, seed) {
    var teams = regions[r][String(seed)], bx = X(side, x, SLOT_W);
    svg.rect(bx, sy, SLOT_W, SLOT_H, WHITE);
    var sx = side === 0 ? bx : bx + SLOT_W - SEED_W;
    svg.rect(sx, sy, SEED_W, SLOT_H, SEED_BG);
    svg.text(sx + SEED_W / 2, sy + 19, seed, { size: 14, weight: 800, anchor: "middle" });
    var inner = side === 0 ? bx + SEED_W + 6 : bx + 6, innerR = side === 0 ? bx + SLOT_W - 6 : bx + SLOT_W - SEED_W - 6;
    if (teams.length === 1) {
      var a = teams[0], moved = br.moved && br.moved[a] ? " \u2195" : "";
      if (side === 0) {
        svg.image(logo(a), inner, sy + 4, 20);
        svg.text(inner + 26, sy + 19, name(a) + moved, { size: 14, weight: 600 });
        if (o.isAuto(a)) svg.text(innerR, sy + 19, "\ud83c\udfc6", { size: 12, anchor: "end" });
      } else {
        svg.image(logo(a), innerR - 20, sy + 4, 20);
        svg.text(innerR - 26, sy + 19, name(a) + moved, { size: 14, weight: 600, anchor: "end" });
        if (o.isAuto(a)) svg.text(inner, sy + 19, "\ud83c\udfc6", { size: 12 });
      }
    } else {
      teams.forEach(function(a, i) {
        var ly = sy + 1 + i * 13;
        if (side === 0) { svg.image(logo(a), inner, ly + 1, 11); svg.text(inner + 15, ly + 10.5, name(a), { size: 11, weight: 600 }); }
        else { svg.image(logo(a), innerR - 11, ly + 1, 11); svg.text(innerR - 15, ly + 10.5, name(a), { size: 11, weight: 600, anchor: "end" }); }
      });
      svg.text(side === 0 ? innerR : inner, sy + 18, "OPENING RD", { size: 8.5, weight: 700, fill: ORANGE, anchor: side === 0 ? "end" : "start", spacing: 0.4 });
    }
    svg.rect(bx, sy, SLOT_W, SLOT_H, null, LINE);
  }
  function drawBox(side, k, cy) { var x = X(side, colX[k], BOX_W); svg.rect(x, cy - BOX_H / 2, BOX_W, BOX_H, WHITE, LINE); return x; }
  function connect(side, k, ya, yb) {
    var x1, xm, x2;
    if (side === 0) { x1 = M + colX[k] + colW[k]; xm = x1 + CG / 2; x2 = M + colX[k + 1]; }
    else { x1 = W - M - colX[k] - colW[k]; xm = x1 - CG / 2; x2 = W - M - colX[k + 1]; }
    var ym = (ya + yb) / 2;
    svg.line([[x1, ya], [xm, ya], [xm, yb], [x1, yb]]);
    svg.line([[xm, ym], [x2, ym]]);
    return ym;
  }
  var REG_H = 26 + 4 * (17 + 2 * (2 * SLOT_H + 3 + 8) + 4), regionCenter = {};
  [[0, left], [1, right]].forEach(function(sp) {
    var side = sp[0], pair = sp[1];
    pair.forEach(function(r, idx) {
      var ry = y + idx * (REG_H + 26), site = REGION_SITE[r][0], rdates = REGION_SITE[r][1];
      var hx = side === 0 ? M : W - M, anchor = side === 0 ? "start" : "end";
      svg.text(hx, ry + 17, r.toUpperCase(), { size: 19, weight: 800, fill: NAVY, anchor: anchor, spacing: 1.5 });
      var off = (r === "South" || r === "West" || r === "East") ? 92 : 118;
      svg.text(hx + (side === 0 ? off : -off), ry + 17, site + " \u00b7 " + rdates, { size: 12.5, weight: 600, fill: ORANGE, anchor: anchor });
      var sy = ry + 26, centers = [];
      for (var p = 0; p < 4; p++) {
        var seeds = BRACKET_ORDER.slice(p * 4, p * 4 + 4), siteP = siteOf(r, seeds[0]);
        svg.text(hx, sy + 12, siteP.toUpperCase() + " \u00b7 " + POD_DATES[SITE_DAY[siteP]].toUpperCase(), { size: 10, weight: 700, fill: DIM, anchor: anchor, spacing: 0.6 });
        sy += 17;
        for (var gi = 0; gi < 2; gi++) {
          for (var si = 0; si < 2; si++) {
            drawSlot(side, 0, sy, r, seeds[gi * 2 + si]);
            centers.push(sy + SLOT_H / 2);
            sy += SLOT_H + (si === 0 ? 3 : 0);
          }
          sy += 8;
        }
        sy += 4;
      }
      var cur = centers;
      for (var k = 0; k < 4; k++) {
        var nxt = [];
        for (var i = 0; i < cur.length; i += 2) { var ym = connect(side, k, cur[i], cur[i + 1]); drawBox(side, k + 1, ym); nxt.push(ym); }
        cur = nxt;
      }
      regionCenter[r] = cur[0];
    });
  });

  var cx0 = M + SIDE_W, semiY = {};
  [[0, left], [1, right]].forEach(function(sp) {
    var side = sp[0], pair = sp[1], ya = regionCenter[pair[0]], yb = regionCenter[pair[1]];
    var x1 = side === 0 ? cx0 : W - M - SIDE_W, xm = side === 0 ? x1 + CG / 2 + 6 : x1 - CG / 2 - 6, ym = (ya + yb) / 2;
    var sx = side === 0 ? cx0 + CG + 12 : W - M - SIDE_W - CG - 12 - BOX_W;
    svg.line([[x1, ya], [xm, ya], [xm, yb], [x1, yb]]);
    svg.line([[xm, ym], [side === 0 ? sx : sx + BOX_W, ym]]);
    svg.rect(sx, ym - BOX_H / 2, BOX_W, BOX_H, WHITE, LINE);
    semiY[side] = [sx, ym];
    svg.text(sx + BOX_W / 2, ym + 26, pair[0] + " vs. " + pair[1], { size: 10.5, weight: 600, fill: DIM, anchor: "middle" });
  });
  var ymc = semiY[0][1], chx = W / 2 - CHAMP_W / 2;
  svg.line([[semiY[0][0] + BOX_W, ymc], [chx, ymc]]);
  svg.line([[semiY[1][0], ymc], [chx + CHAMP_W, ymc]]);
  svg.rect(chx, ymc - 17, CHAMP_W, 34, WHITE, NAVY, 2.5);
  svg.text(W / 2, ymc - 26, "NATIONAL CHAMPION", { size: 11, weight: 800, fill: NAVY, anchor: "middle", spacing: 1 });
  svg.text(W / 2, ymc - 150, "FINAL FOUR", { size: 30, weight: 800, fill: NAVY, anchor: "middle", spacing: 2 });
  svg.text(W / 2, ymc - 124, dates.final_four.toUpperCase(), { size: 14, weight: 700, fill: ORANGE, anchor: "middle", spacing: 1.5 });
  svg.text(W / 2, ymc - 98, "Semifinals: " + left[0] + " vs. " + left[1] + " \u00b7 " + right[0] + " vs. " + right[1], { size: 11.5, fill: DIM, anchor: "middle" });

  var outs = o.outs || [], bw = (CENTER_W - 40) / 2, by0 = ymc + 70, listH = 0;
  outs.forEach(function(ot, k) {
    var ts = ot[1].slice(0, 4), bx = cx0 + 14 + k * (bw + 12);
    svg.rect(bx, by0, bw, 24, SEED_BG);
    svg.text(bx + bw / 2, by0 + 17, ot[0], { size: 11.5, weight: 800, anchor: "middle", spacing: 0.8 });
    ts.forEach(function(a, i) {
      var ty = by0 + 24 + i * 25;
      if (i % 2) svg.rect(bx, ty, bw, 25, ALT);
      svg.image(logo(a), bx + 7, ty + 4, 17);
      svg.text(bx + 30, ty + 17, name(a), { size: 12.5, weight: 600 });
    });
    svg.rect(bx, by0, bw, 24 + 4 * 25, null, LINE);
    listH = 24 + 4 * 25;
  });
  var tot = {};
  Object.keys(regions).forEach(function(r) { tot[r] = [1, 2, 3, 4].reduce(function(s, sd) { return s + true_[regions[r][String(sd)][0]]; }, 0); });
  var notes = o.notes.concat(["Top-16 true-seed totals: " + left.concat(right).map(function(r) { return r + " " + tot[r]; }).join(" \u00b7 ") + ".",
                              "#n = overall seed.  \ud83c\udfc6 = automatic bid." + (br.moved && Object.keys(br.moved).length ? "  \u2195 = moved one seed line." : "")]);
  var ny = by0 + (listH ? listH + 28 : 10);
  notes.forEach(function(n, i) { svg.text(W / 2, ny + i * 17, n, { size: 11, fill: DIM, anchor: "middle" }); });
  svg.text(W / 2, ny + notes.length * 17 + 14, "grantleycbb.github.io/cbb-rankings", { size: 11.5, weight: 700, fill: NAVY, anchor: "middle" });

  var H = y + 2 * REG_H + 26 + M;
  return { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="' + Math.round(W) + '" height="' + Math.round(H) + '" viewBox="0 0 ' + Math.round(W) + " " + Math.round(H) + '" ' +
                'font-family="' + FONT + '"><rect width="100%" height="100%" fill="#fff"/>' + svg.parts.join("\n") + "</svg>", W: W, H: H };
}

/* ================================================================ the page */
var BB_CSS = [
  "#bbRoot{max-width:1100px}",
  "#bbRoot .bb-intro{font-size:.85rem;color:var(--text-dim);line-height:1.55;margin:2px 0 12px;max-width:820px}",
  "#bbRoot .bb-intro b{color:var(--text)}",
  "#bbRoot .bb-top{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}",
  "#bbRoot .bb-btn{background:var(--surface);border:1px solid var(--border);color:var(--text);border-radius:8px;padding:7px 12px;font-size:.82rem;cursor:pointer;font-family:inherit}",
  "#bbRoot .bb-btn:hover{border-color:var(--accent)}",
  "#bbRoot .bb-btn:disabled{opacity:.5;cursor:default}",
  "#bbRoot .bb-go{background:#e8742a;border-color:#e8742a;color:#fff;font-weight:700;font-size:.95rem;padding:10px 22px}",
  "#bbRoot .bb-go:hover{border-color:#e8742a;filter:brightness(1.08)}",
  "#bbRoot .bb-go:disabled{background:var(--surface);border-color:var(--border);color:var(--text-dim);filter:none}",
  "#bbRoot .bb-stats{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}",
  "#bbRoot .bb-stat{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:8px 14px;min-width:118px}",
  "#bbRoot .bb-stat .k{font-size:.68rem;letter-spacing:.06em;text-transform:uppercase;color:var(--text-dim);font-weight:700}",
  "#bbRoot .bb-stat .v{font-size:1.25rem;font-weight:800;color:var(--text);font-variant-numeric:tabular-nums}",
  "#bbRoot .bb-stat .v small{font-size:.8rem;color:var(--text-dim);font-weight:600}",
  "#bbRoot .bb-stat.done .v{color:var(--green)} #bbRoot .bb-stat.over .v{color:var(--red)}",
  "#bbRoot .bb-bar{height:6px;border-radius:3px;background:var(--border);overflow:hidden;margin-top:6px}",
  "#bbRoot .bb-bar i{display:block;height:100%;background:#e8742a}",
  "#bbRoot .bb-confs{display:flex;flex-wrap:wrap;gap:5px;margin:4px 0 14px}",
  "#bbRoot .bb-conf{font-size:.72rem;padding:3px 8px;border-radius:12px;border:1px solid var(--border);color:var(--text-dim);cursor:pointer;background:transparent;font-family:inherit;display:inline-flex;align-items:center;gap:4px}",
  "#bbRoot .bb-conf.have{border-color:transparent;background:rgba(63,185,80,.14);color:var(--text)}",
  "#bbRoot .bb-conf.miss{border-style:dashed}",
  "#bbRoot .bb-conf.miss:hover{border-color:#e8742a;color:var(--text)}",
  "#bbRoot .bb-conf img{width:14px;height:14px;object-fit:contain}",
  "#bbRoot .bb-search{position:sticky;top:0;z-index:20;background:var(--bg);padding:6px 0 8px}",
  "#bbRoot .bb-search input{width:100%;box-sizing:border-box;font-size:1rem;padding:12px 14px 12px 40px;border-radius:10px;border:2px solid var(--border);background:var(--surface);color:var(--text);outline:none;font-family:inherit}",
  "#bbRoot .bb-search input:focus{border-color:#e8742a}",
  "#bbRoot .bb-search .ic{position:absolute;left:14px;top:50%;transform:translateY(-50%);color:var(--text-dim);font-size:1rem;pointer-events:none}",
  "#bbRoot .bb-sw{position:relative}",
  "#bbRoot .bb-dd{position:absolute;left:0;right:0;top:100%;margin-top:4px;background:var(--surface);border:1px solid var(--border);border-radius:10px;box-shadow:0 10px 28px rgba(0,0,0,.28);overflow:hidden;max-height:380px;overflow-y:auto}",
  "#bbRoot .bb-opt{display:flex;align-items:center;gap:10px;padding:9px 12px;cursor:pointer;border-bottom:1px solid var(--border)}",
  "#bbRoot .bb-opt:last-child{border-bottom:0}",
  "#bbRoot .bb-opt.act{background:rgba(232,116,42,.14)}",
  "#bbRoot .bb-opt.dis{opacity:.5;cursor:default}",
  "#bbRoot .bb-opt img,#bbRoot .bb-row img{width:24px;height:24px;object-fit:contain;flex:none}",
  "#bbRoot .bb-opt .nm{font-weight:700;color:var(--text)} #bbRoot .bb-opt .sub{font-size:.75rem;color:var(--text-dim)}",
  "#bbRoot .bb-opt .tag{margin-left:auto;font-size:.72rem;color:var(--text-dim);white-space:nowrap}",
  "#bbRoot .bb-opt .tag.add{color:#e8742a;font-weight:700}",
  "#bbRoot .bb-empty{padding:12px;color:var(--text-dim);font-size:.85rem}",
  "#bbRoot .bb-list{border:1px solid var(--border);border-radius:10px;overflow:hidden;margin-bottom:14px}",
  "#bbRoot .bb-line{display:flex;align-items:center;gap:8px;padding:5px 12px;background:var(--surface);border-bottom:1px solid var(--border);font-size:.7rem;font-weight:800;letter-spacing:.08em;color:var(--text-dim)}",
  "#bbRoot .bb-row{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--border);background:var(--bg)}",
  "#bbRoot .bb-row:last-child{border-bottom:0}",
  "#bbRoot .bb-row.drag{opacity:.4} #bbRoot .bb-row.over{box-shadow:inset 0 2px 0 #e8742a}",
  "#bbRoot .bb-row.flash{animation:bbflash 1.2s ease}",
  "@keyframes bbflash{0%{background:rgba(232,116,42,.3)}100%{background:var(--bg)}}",
  "#bbRoot .bb-grip{cursor:grab;color:var(--text-dim);font-size:.9rem;padding:0 2px;user-select:none}",
  "#bbRoot .bb-pos{width:40px;text-align:center;font-weight:800;font-size:.85rem;padding:4px 2px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--text);font-family:inherit;-moz-appearance:textfield}",
  "#bbRoot .bb-pos::-webkit-inner-spin-button{-webkit-appearance:none}",
  "#bbRoot .bb-pos:hover,#bbRoot .bb-pos:focus{border-color:var(--border);background:var(--surface);outline:none}",
  "#bbRoot .bb-seed{font-size:.68rem;font-weight:800;color:var(--text-dim);background:var(--surface);border:1px solid var(--border);border-radius:5px;padding:1px 5px;min-width:16px;text-align:center}",
  "#bbRoot .bb-tm{flex:1;min-width:0;line-height:1.2}",
  "#bbRoot .bb-tm .nm{font-weight:700;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}",
  "#bbRoot .bb-tm .sub{font-size:.72rem;color:var(--text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}",
  "#bbRoot .bb-or{color:#e8742a;font-weight:700}",
  "#bbRoot .bb-aq{border:1px solid var(--border);background:transparent;border-radius:6px;font-size:.68rem;font-weight:800;padding:4px 7px;cursor:pointer;color:var(--text-dim);font-family:inherit;white-space:nowrap}",
  "#bbRoot .bb-aq.on{background:#e8742a;border-color:#e8742a;color:#fff}",
  "#bbRoot .bb-aq:not(.on):hover{border-color:#e8742a;color:var(--text)}",
  "#bbRoot .bb-ib{border:0;background:transparent;color:var(--text-dim);cursor:pointer;font-size:.95rem;width:28px;height:28px;border-radius:6px;font-family:inherit;flex:none}",
  "#bbRoot .bb-ib:hover{background:var(--surface);color:var(--text)}",
  "#bbRoot .bb-ib.x:hover{color:var(--red)}",
  "#bbRoot .bb-hint{padding:22px;text-align:center;color:var(--text-dim);font-size:.88rem;line-height:1.6}",
  "#bbRoot .bb-check{border-radius:10px;padding:12px 14px;margin-bottom:12px;font-size:.85rem;line-height:1.5;border:1px solid var(--border);background:var(--surface)}",
  "#bbRoot .bb-check.ok{border-color:rgba(63,185,80,.5)}",
  "#bbRoot .bb-check ul{margin:4px 0 0 18px;padding:0} #bbRoot .bb-check li{margin:2px 0}",
  "#bbRoot .bb-check b{color:var(--text)}",
  "#bbRoot .bb-build{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}",
  "#bbRoot .bb-out{margin-top:6px;scroll-margin-top:90px}",
  "#bbRoot .bb-svg{overflow-x:auto;border:1px solid var(--border);border-radius:10px;background:#fff;-webkit-overflow-scrolling:touch}",
  "#bbRoot .bb-svg svg{display:block;width:100%;min-width:900px;height:auto}",
  "#bbRoot .bb-notes{font-size:.8rem;color:var(--text-dim);margin-top:10px;line-height:1.5}",
  "#bbRoot .bb-notes summary{cursor:pointer;color:var(--text);font-weight:600}",
  "#bbRoot .bb-err{color:var(--red);font-weight:600}",
  "@media (max-width:768px){#bbRoot .bb-search{padding-left:56px}}",
  "@media (max-width:640px){#bbRoot .bb-grip{display:none} #bbRoot .bb-row{gap:5px;padding:6px 6px} #bbRoot .bb-stat{min-width:0;flex:1;padding:7px 10px} #bbRoot .bb-stat .v{font-size:1.05rem} #bbRoot .bb-ib{width:26px}}"
].join("\n");

var ST = { setup: null, setupState: "", list: [], aqPick: {}, q: "", act: 0, result: null, building: false, dragFrom: -1, shareLoaded: false };
var LS_KEY = "cbb_bracket_builder";
var ALIAS = { "uconn": "CONN", "ole miss": "MISS", "pitt": "PITT", "unc": "UNC", "nc state": "NCSU", "umass": "MASS",
              "miami oh": "M-OH", "miami ohio": "M-OH", "saint marys": "SMC", "st marys": "SMC", "zags": "GONZ", "uk": "UK" };

function g() { return root; }
function teams() { return (g().DATA || []); }
function teamOf(a) { return TEAM[a]; }
var TEAM = {}, CONFS = [], SEARCH = [];
function norm(s) {
  return String(s || "").toLowerCase().replace(/&/g, " and ").replace(/['\u2019.]/g, "").replace(/\bst\b/g, "state")
         .replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}
function logoUrl(a) { var n = (g()._logoMap || {})[a]; return n ? "logos/" + encodeURIComponent(n) + ".png" : ""; }
function shortName(a) { return (g()._logoMap || {})[a] || (TEAM[a] ? TEAM[a].team_displayName : a); }
function escH(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }

function indexTeams() {
  TEAM = {}; var cs = {};
  teams().forEach(function(t) {
    TEAM[t.team_abbr] = t;
    if (t.conference) cs[t.conference] = 1;
  });
  CONFS = Object.keys(cs).sort(function(a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
  SEARCH = teams().map(function(t) {
    var keys = [norm(shortName(t.team_abbr)), norm(t.team_displayName), norm(t.team_abbr)];
    Object.keys(ALIAS).forEach(function(k) { if (ALIAS[k] === t.team_abbr) keys.push(k); });
    return { a: t.team_abbr, keys: keys, conf: norm(t.conference) };
  });
}
function eligible(a) {
  var t = TEAM[a];
  return t && !t.ncaa_ineligible && ST.setup && ST.setup.dist.site[a] && ST.setup.dist.region[a];
}

/* ---- state helpers */
function save() {
  try { localStorage.setItem(LS_KEY, JSON.stringify({ season: g().getSeason(), list: ST.list, aq: ST.aqPick })); } catch (e) {}
  if (g().activePage === "bbuilder") history.replaceState(null, "", "#" + hash());
}
function hash() {
  if (!ST.list.length) return "bbuilder";
  var aq = Object.keys(ST.aqPick).filter(function(c) { return ST.aqPick[c] !== firstOf(c); }).map(function(c) { return encodeURIComponent(ST.aqPick[c]); });
  return "bbuilder&l=" + ST.list.map(encodeURIComponent).join(",") + (aq.length ? "&bq=" + aq.join(",") : "");
}
function firstOf(conf) {
  for (var i = 0; i < ST.list.length; i++) if (TEAM[ST.list[i]] && TEAM[ST.list[i]].conference === conf) return ST.list[i];
  return null;
}
function aqOf(conf) {
  var p = ST.aqPick[conf];
  if (p && ST.list.indexOf(p) >= 0) return p;
  return firstOf(conf);
}
function load() {
  var h = location.hash.replace(/^#/, "").split("&"), list = null, aq = null;
  h.forEach(function(p) {
    if (p.indexOf("l=") === 0) list = p.slice(2).split(",").map(decodeURIComponent);
    if (p.indexOf("bq=") === 0) aq = p.slice(3).split(",").map(decodeURIComponent);
  });
  if (list) {
    ST.list = list.filter(function(a, i) { return TEAM[a] && list.indexOf(a) === i; }).slice(0, 76);
    ST.aqPick = {};
    (aq || []).forEach(function(a) { if (TEAM[a]) ST.aqPick[TEAM[a].conference] = a; });
    return;
  }
  try {
    var s = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (s && String(s.season) === String(g().getSeason())) {
      ST.list = (s.list || []).filter(function(a) { return TEAM[a]; }).slice(0, 76);
      ST.aqPick = s.aq || {};
    }
  } catch (e) {}
}

/* the list with seed lines and Opening Round pairs */
function rows() {
  var r = ST.list.map(function(a) { var c = TEAM[a].conference; return { abbr: a, conf: c, aq: aqOf(c) === a }; });
  var f = g().bracketFormat();
  BB.engine.seedField(r, f.aqPlayinGames, f.alPlayinGames);
  return r;
}
function status(r) {
  var have = {}, nAq = 0;
  r.forEach(function(x) { have[x.conf] = 1; if (x.aq) nAq++; });
  var missing = CONFS.filter(function(c) { return !have[c]; });
  var nAl = r.length - nAq, alMax = 76 - CONFS.length;
  var issues = [];
  if (r.length < 76) issues.push("Add <b>" + (76 - r.length) + "</b> more team" + (76 - r.length === 1 ? "" : "s") + " (the field is 76).");
  if (missing.length) issues.push("No team yet from <b>" + missing.length + "</b> conference" + (missing.length === 1 ? "" : "s") + ": " + missing.map(escH).join(", ") +
                                   ". Every conference gets an automatic bid.");
  if (nAl > alMax) issues.push("<b>" + nAl + "</b> at-large teams: the field has room for " + alMax + " (76 minus " + CONFS.length + " automatic bids). Remove " + (nAl - alMax) + ".");
  var bad = r.filter(function(x) { return !eligible(x.abbr); });
  if (bad.length) issues.push(bad.map(function(x) { return escH(shortName(x.abbr)); }).join(", ") + " can't be in the field this season (not eligible for the NCAA tournament).");
  return { have: have, missing: missing, nAq: nAq, nAl: nAl, alMax: alMax, issues: issues, ok: !issues.length };
}

/* ---- actions */
function add(a) {
  if (!TEAM[a] || ST.list.indexOf(a) >= 0 || !eligible(a) || ST.list.length >= 76) return;
  ST.list.push(a); ST.result = null; ST.q = ""; ST.act = 0;
  save(); draw({ flash: a, focus: true });
}
function removeAt(i) { var a = ST.list.splice(i, 1)[0]; if (a && ST.aqPick[TEAM[a].conference] === a) delete ST.aqPick[TEAM[a].conference]; ST.result = null; save(); draw(); }
function moveTo(i, j) {
  j = Math.max(0, Math.min(ST.list.length - 1, j));
  if (i === j) { draw(); return; }
  var a = ST.list.splice(i, 1)[0];
  ST.list.splice(j, 0, a); ST.result = null; save(); draw({ flash: a });
}
function setAq(a) { var c = TEAM[a].conference; if (aqOf(c) === a) return; ST.aqPick[c] = a; ST.result = null; save(); draw({ flash: a }); }
function loadMine() {
  var f = teams().filter(function(t) { return t.bracket === "auto" || t.bracket === "at-large"; })
                 .sort(function(x, y) { return (x.proj_rank_seed || 999) - (y.proj_rank_seed || 999); });
  if (!f.length) return;
  ST.list = f.map(function(t) { return t.team_abbr; }).slice(0, 76);
  ST.aqPick = {};
  f.forEach(function(t) { if (t.bracket === "auto") ST.aqPick[t.conference] = t.team_abbr; });
  ST.result = null; save(); draw();
}
function clearAll() {
  if (ST.list.length && !confirm("Clear your whole seed list?")) return;
  ST.list = []; ST.aqPick = {}; ST.result = null; save(); draw({ focus: true });
}

/* ---- search */
function search(q) {
  var n = norm(q);
  if (!n) return [];
  var aliasHit = ALIAS[n];
  var out = [];
  SEARCH.forEach(function(s) {
    var score = null;
    if (s.a === aliasHit) score = -1;
    s.keys.forEach(function(k) {
      var sc = k === n ? 0 : k.indexOf(n) === 0 ? 1 : (" " + k).indexOf(" " + n) >= 0 ? 2 : k.indexOf(n) >= 0 ? 4 : null;
      if (sc !== null && (score === null || sc < score)) score = sc;
    });
    if (score === null && n.length >= 3 && (s.conf === n || s.conf.indexOf(n) === 0)) score = 3;
    if (score !== null) out.push([score, s.a]);
  });
  out.sort(function(x, y) {
    return x[0] - y[0] || ((TEAM[x[1]].rank_net || 999) - (TEAM[y[1]].rank_net || 999));
  });
  return out.slice(0, 12).map(function(x) { return x[1]; });
}

/* ---- drawing */
var ROOT = null;
function draw(o) {
  o = o || {};
  if (!ROOT) return;
  var r = rows(), st = status(r);
  var hadFocus = document.activeElement && document.activeElement.id === "bbQ";
  var nearCut = ST.list.length;
  var h = [];
  h.push('<div class="bb-intro">Build your own NCAA tournament bracket. <b>Add 76 teams in seed-list order</b> (best first): start typing a team and click it, or press Enter. ' +
         'The best team from each conference is its <b>automatic bid</b>; tap AQ on another team to make it the champion instead. Then hit <b>Build bracket</b> and your seed list is placed into regions, pods and sites by the NCAA\u2019s bracketing principles, the same way My Bracket is.</div>');
  h.push('<div class="bb-top"><button class="bb-btn" data-act="mine">\u21bb Start from my projected field</button>' +
         '<button class="bb-btn" data-act="clear"' + (ST.list.length ? "" : " disabled") + '>Clear list</button>' +
         '<button class="bb-btn" data-act="share"' + (ST.list.length ? "" : " disabled") + '>\ud83d\udd17 Copy link to this list</button></div>');
  var pct = Math.round(100 * ST.list.length / 76);
  h.push('<div class="bb-stats">' +
         '<div class="bb-stat' + (ST.list.length === 76 ? " done" : "") + '"><div class="k">Teams</div><div class="v">' + ST.list.length + ' <small>/ 76</small></div><div class="bb-bar"><i style="width:' + pct + '%"></i></div></div>' +
         '<div class="bb-stat' + (!st.missing.length ? " done" : "") + '"><div class="k">Conferences</div><div class="v">' + (CONFS.length - st.missing.length) + ' <small>/ ' + CONFS.length + '</small></div><div class="bb-bar"><i style="width:' + Math.round(100 * (CONFS.length - st.missing.length) / CONFS.length) + '%"></i></div></div>' +
         '<div class="bb-stat' + (st.nAl > st.alMax ? " over" : st.nAl === st.alMax ? " done" : "") + '"><div class="k">At-large</div><div class="v">' + st.nAl + ' <small>/ ' + st.alMax + '</small></div><div class="bb-bar"><i style="width:' + Math.min(100, Math.round(100 * st.nAl / st.alMax)) + '%"></i></div></div>' +
         '</div>');
  h.push('<div class="bb-confs">' + CONFS.map(function(c) {
    var aq = aqOf(c);
    return st.have[c]
      ? '<button class="bb-conf have" data-conf="' + escH(c) + '" title="' + escH(c) + ' automatic bid: ' + escH(shortName(aq)) + '"><img src="' + logoUrl(aq) + '" alt="" onerror="this.remove()">' + escH(c) + '</button>'
      : '<button class="bb-conf miss" data-conf="' + escH(c) + '" title="Show ' + escH(c) + ' teams">+ ' + escH(c) + '</button>';
  }).join("") + '</div>');
  var full = ST.list.length >= 76;
  h.push('<div class="bb-search"><div class="bb-sw"><span class="ic">\ud83d\udd0d</span><input id="bbQ" autocomplete="off" spellcheck="false" placeholder="' +
         (full ? "The field is full \u2014 remove a team to add another" : "Type a team or conference to add #" + (ST.list.length + 1) + "\u2026") + '" value="' + escH(ST.q) + '"' + (full ? " disabled" : "") + '>' +
         '<div class="bb-dd" id="bbDD" style="display:none"></div></div></div>');
  if (!r.length) {
    h.push('<div class="bb-list"><div class="bb-hint">Your seed list is empty.<br>Type a team above to add your overall No. 1 seed, or start from my projected field and make your changes.</div></div>');
  } else {
    var lastLine = null;
    h.push('<div class="bb-list" id="bbList">');
    r.forEach(function(x, i) {
      var t = TEAM[x.abbr];
      if (x.line !== lastLine && (lastLine === null || x.line > lastLine)) {
        h.push('<div class="bb-line">' + x.line + ' SEEDS</div>');
        lastLine = x.line;
      }
      var sub = escH(t.conference) + (t.record ? " \u00b7 " + escH(t.record) : "") + (t.rank_net ? " \u00b7 NET " + t.rank_net : "");
      if (x.playin) sub = '<span class="bb-or">Opening Round vs ' + escH(shortName(x.opp.abbr)) + '</span> \u00b7 ' + sub;
      if (!eligible(x.abbr)) sub = '<span class="bb-err">Not eligible</span> \u00b7 ' + sub;
      h.push('<div class="bb-row" draggable="true" data-i="' + i + '" data-a="' + escH(x.abbr) + '">' +
             '<span class="bb-grip" title="Drag to move">\u2807</span>' +
             '<input class="bb-pos" type="number" min="1" max="76" value="' + (i + 1) + '" data-pos="' + i + '" title="Type a new position and press Enter" inputmode="numeric">' +
             '<span class="bb-seed" title="Seed line">' + x.line + '</span>' +
             '<img src="' + logoUrl(x.abbr) + '" alt="" onerror="this.style.visibility=\'hidden\'">' +
             '<span class="bb-tm"><span class="nm">' + escH(shortName(x.abbr)) + '</span><span class="sub">' + sub + '</span></span>' +
             '<button class="bb-aq' + (x.aq ? " on" : "") + '" data-aq="' + i + '" title="' + (x.aq ? escH(t.conference) + "\u2019s automatic bid" : "Make " + escH(shortName(x.abbr)) + " the " + escH(t.conference) + " automatic bid") + '">' + (x.aq ? "\ud83c\udfc6 AQ" : "AQ") + '</button>' +
             '<button class="bb-ib" data-up="' + i + '" title="Move up"' + (i ? "" : " disabled") + '>\u2191</button>' +
             '<button class="bb-ib" data-dn="' + i + '" title="Move down"' + (i < r.length - 1 ? "" : " disabled") + '>\u2193</button>' +
             '<button class="bb-ib x" data-rm="' + i + '" title="Remove">\u2715</button></div>');
    });
    h.push('</div>');
  }
  h.push('<div class="bb-check' + (st.ok ? " ok" : "") + '">' + (st.ok
    ? "\u2705 <b>Ready.</b> 76 teams, every conference has its automatic bid, and " + st.alMax + " at-large teams."
    : "<b>Before you build:</b><ul>" + st.issues.map(function(x) { return "<li>" + x + "</li>"; }).join("") + "</ul>") + '</div>');
  h.push('<div class="bb-build"><button class="bb-btn bb-go" data-act="build"' + (st.ok && !ST.building ? "" : " disabled") + '>' + (ST.building ? "Building\u2026" : "\ud83c\udfc0 Build bracket") + '</button>' +
         (ST.result && ST.result.svg ? '<button class="bb-btn" data-act="img">\ud83d\udcf7 Save bracket image</button>' : "") + '</div>');
  h.push('<div class="bb-out" id="bbOut">' + outHtml() + '</div>');
  ROOT.innerHTML = h.join("");
  wire();
  if (o.flash) {
    var el = ROOT.querySelector('.bb-row[data-a="' + (window.CSS && CSS.escape ? CSS.escape(o.flash) : o.flash) + '"]');
    if (el) { el.classList.add("flash"); if (!o.focus) el.scrollIntoView({ block: "nearest" }); }
  }
  if (o.focus || hadFocus) { var q = document.getElementById("bbQ"); if (q && !q.disabled) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); if (ST.q) openDD(); } }
}
function outHtml() {
  var R = ST.result;
  if (!R) return "";
  if (R.error) return '<div class="bb-check"><span class="bb-err">This seed list can\u2019t be bracketed by the NCAA\u2019s rules.</span> ' +
    'Usually that\u2019s too many teams from one conference on the same or neighboring seed lines (teams from the same league can\u2019t meet in the first round). ' +
    'Try moving a team or two up or down a line and build again.<div style="font-size:.75rem;color:var(--text-dim);margin-top:6px">Details: ' + escH(R.error) + '</div></div>';
  var mv = Object.keys(R.br.moved || {}), moveNote = "";
  if (mv.length) {
    var ups = mv.filter(function(a) { return R.br.moved[a] < lineOfResult(R, a, true); }), downs = mv.filter(function(a) { return ups.indexOf(a) < 0; });
    moveNote = '<div class="bb-check">\u2195 <b>One seed-line swap was needed</b> to follow the bracketing rules: ' +
      downs.map(shortName).map(escH).join(" / ") + ' moved down to the ' + R.br.moved[downs[0]] + ' line and ' +
      ups.map(shortName).map(escH).join(" / ") + ' moved up to the ' + R.br.moved[ups[0]] + ' line (marked \u2195 in the bracket).</div>';
  }
  var notes = (R.br.notes || []).map(function(n) { return "<li>" + escH(n) + "</li>"; }).join("");
  return moveNote + '<div class="bb-svg">' + R.svg + '</div>' +
         (notes ? '<details class="bb-notes"><summary>How it was placed (' + R.br.notes.length + ' note' + (R.br.notes.length === 1 ? "" : "s") + ')</summary><ul>' + notes + '</ul></details>' : "");
}
function lineOfResult(R, a) { return R.lines[a]; }
function openDD() {
  var dd = document.getElementById("bbDD");
  if (!dd) return;
  var res = search(ST.q);
  if (!ST.q) { dd.style.display = "none"; return; }
  ST.act = Math.max(0, Math.min(ST.act, res.length - 1));
  dd.innerHTML = res.length ? res.map(function(a, i) {
    var t = TEAM[a], pos = ST.list.indexOf(a), ok = eligible(a);
    var tag = pos >= 0 ? "\u2713 #" + (pos + 1) : !ok ? "not eligible" : ST.list.length >= 76 ? "field full" : "+ add #" + (ST.list.length + 1);
    var dis = pos >= 0 || !ok || ST.list.length >= 76;
    return '<div class="bb-opt' + (i === ST.act ? " act" : "") + (dis ? " dis" : "") + '" data-add="' + escH(a) + '">' +
           '<img src="' + logoUrl(a) + '" alt="" onerror="this.style.visibility=\'hidden\'"><div><div class="nm">' + escH(shortName(a)) + '</div>' +
           '<div class="sub">' + escH(t.conference) + (t.record ? " \u00b7 " + escH(t.record) : "") + (t.rank_net ? " \u00b7 NET " + t.rank_net : "") + '</div></div>' +
           '<span class="tag' + (dis ? "" : " add") + '">' + tag + '</span></div>';
  }).join("") : '<div class="bb-empty">No team matches \u201c' + escH(ST.q) + '\u201d</div>';
  dd.style.display = "";
  dd.dataset.res = res.join("\u0001");
}
function wire() {
  var q = document.getElementById("bbQ"), dd = document.getElementById("bbDD");
  if (q) {
    q.oninput = function() { ST.q = q.value; ST.act = 0; openDD(); };
    q.onfocus = function() { if (ST.q) openDD(); };
    q.onblur = function() { setTimeout(function() { if (dd) dd.style.display = "none"; }, 150); };
    q.onkeydown = function(e) {
      var res = (dd.dataset.res || "").split("\u0001").filter(Boolean);
      if (e.key === "ArrowDown") { ST.act = Math.min(res.length - 1, ST.act + 1); openDD(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { ST.act = Math.max(0, ST.act - 1); openDD(); e.preventDefault(); }
      else if (e.key === "Enter") {
        var pick = res[ST.act];
        if (pick && ST.list.indexOf(pick) < 0 && eligible(pick)) add(pick);
        else { var first = res.filter(function(a) { return ST.list.indexOf(a) < 0 && eligible(a); })[0]; if (first) add(first); }
        e.preventDefault();
      } else if (e.key === "Escape") { ST.q = ""; q.value = ""; dd.style.display = "none"; }
    };
  }
  if (dd) dd.onmousedown = function(e) {
    var o = e.target.closest("[data-add]");
    if (!o || o.classList.contains("dis")) { e.preventDefault(); return; }
    e.preventDefault(); add(o.dataset.add);
  };
  ROOT.onclick = function(e) {
    var b = e.target.closest("button");
    if (!b || b.disabled) return;
    if (b.dataset.act === "mine") loadMine();
    else if (b.dataset.act === "clear") clearAll();
    else if (b.dataset.act === "share") share(b);
    else if (b.dataset.act === "build") build();
    else if (b.dataset.act === "img") saveImage(b);
    else if (b.dataset.conf) { ST.q = b.dataset.conf; ST.act = 0; var qq = document.getElementById("bbQ"); if (qq && !qq.disabled) { qq.value = ST.q; qq.focus(); openDD(); qq.scrollIntoView({ block: "nearest" }); } }
    else if (b.dataset.aq) setAq(ST.list[+b.dataset.aq]);
    else if (b.dataset.up) moveTo(+b.dataset.up, +b.dataset.up - 1);
    else if (b.dataset.dn) moveTo(+b.dataset.dn, +b.dataset.dn + 1);
    else if (b.dataset.rm) removeAt(+b.dataset.rm);
  };
  ROOT.querySelectorAll(".bb-pos").forEach(function(inp) {
    var go = function() { var v = parseInt(inp.value, 10); if (!isNaN(v)) moveTo(+inp.dataset.pos, v - 1); };
    inp.onkeydown = function(e) { if (e.key === "Enter") { e.preventDefault(); go(); } };
    inp.onchange = go;
    inp.onfocus = function() { inp.select(); };
  });
  var list = document.getElementById("bbList");
  if (list) {
    list.ondragstart = function(e) {
      var row = e.target.closest(".bb-row"); if (!row || e.target.closest("input,button")) return;
      ST.dragFrom = +row.dataset.i; row.classList.add("drag");
      try { e.dataTransfer.setData("text/plain", row.dataset.a); e.dataTransfer.effectAllowed = "move"; } catch (x) {}
    };
    list.ondragover = function(e) {
      var row = e.target.closest(".bb-row"); if (!row || ST.dragFrom < 0) return;
      e.preventDefault();
      list.querySelectorAll(".over").forEach(function(x) { x.classList.remove("over"); });
      row.classList.add("over");
    };
    list.ondrop = function(e) {
      var row = e.target.closest(".bb-row"); if (!row || ST.dragFrom < 0) return;
      e.preventDefault();
      var from = ST.dragFrom; ST.dragFrom = -1;
      moveTo(from, +row.dataset.i);
    };
    list.ondragend = function() { ST.dragFrom = -1; list.querySelectorAll(".drag,.over").forEach(function(x) { x.classList.remove("drag", "over"); }); };
  }
}
function share(btn) {
  var url = location.href.split("#")[0] + "#" + hash();
  var done = function() { var t = btn.textContent; btn.textContent = "\u2713 Link copied"; setTimeout(function() { btn.textContent = t; }, 1600); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function() { prompt("Copy this link:", url); });
  else prompt("Copy this link:", url);
}

/* ---- build */
function build() {
  var r = rows(), st = status(r);
  if (!st.ok || ST.building) return;
  ST.building = true; ST.result = null; draw();
  setTimeout(function() {
    var field = r.map(function(x) { return { team_abbr: x.abbr, conference: x.conf, proj_seed: x.line, playin: x.playin, playin_opp: x.opp ? x.opp.abbr : null }; });
    try {
      var br = BB.engine.buildBracket(field, ST.setup);
      var auto = {};
      r.forEach(function(x) { if (x.aq) auto[x.abbr] = 1; });
      var d = new Date(), M = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
      var rendered = BB.renderSvg(br, {
        name: shortName, logo: function(a) { return logoUrl(a) || null; }, isAuto: function(a) { return !!auto[a]; },
        brand: "grantley_cbb.png", title: g().getSeason() + " NCAA TOURNAMENT", subtitle: "MY BRACKET \u00b7 built with grantley cbb",
        right1: "My Selection Sunday seed list \u00b7 " + M[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear(),
        right2: "Bracketed by the NCAA's 2026-27 principles and procedures", outs: [],
        notes: ["Seed list: my own, bracketed with the grantley cbb Bracket Builder.", "Top-four lines in seed-list order, each at its closest site",
                "its conference and region-balance rules allow."] });
      var lines = {};
      r.forEach(function(x) { lines[x.abbr] = x.line; });
      ST.result = { br: br, svg: rendered.svg, lines: lines };
    } catch (e) {
      ST.result = { error: e && e.message ? e.message : String(e) };
    }
    ST.building = false;
    draw();
    var out = document.getElementById("bbOut");
    if (out) out.scrollIntoView({ behavior: "smooth", block: "start" });
  }, 30);
}
function saveImage(btn) {
  if (!ST.result || !ST.result.svg) return;
  btn.disabled = true; var label = btn.textContent; btn.textContent = "Making image\u2026";
  var done = function() { btn.disabled = false; btn.textContent = label; };
  var doc = new DOMParser().parseFromString(ST.result.svg, "image/svg+xml"), svg = doc.documentElement;
  var imgs = Array.prototype.slice.call(svg.getElementsByTagName("image")), urls = {};
  imgs.forEach(function(el) { var h = el.getAttribute("href"); if (h && h.indexOf("data:") !== 0) urls[h] = null; });
  Promise.all(Object.keys(urls).map(function(u) {
    return fetch(u).then(function(r) { return r.ok ? r.blob() : null; }).then(function(b) {
      if (!b) return;
      return new Promise(function(res) { var fr = new FileReader(); fr.onload = function() { urls[u] = fr.result; res(); }; fr.onerror = function() { res(); }; fr.readAsDataURL(b); });
    }).catch(function() {});
  })).then(function() {
    imgs.forEach(function(el) { var h = el.getAttribute("href"); if (urls[h]) el.setAttribute("href", urls[h]); else if (h && h.indexOf("data:") !== 0) el.parentNode.removeChild(el); });
    var W = +svg.getAttribute("width"), H = +svg.getAttribute("height"), SC = 2;
    var url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" }));
    var im = new Image();
    im.onload = function() {
      var cv = document.createElement("canvas"); cv.width = W * SC; cv.height = H * SC;
      var ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(im, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      cv.toBlob(function(blob) {
        var a = document.createElement("a"); a.href = URL.createObjectURL(blob);
        a.download = "my-bracket-grantley-cbb-" + new Date().toISOString().slice(0, 10) + ".png";
        document.body.appendChild(a); a.click(); setTimeout(function() { URL.revokeObjectURL(a.href); a.remove(); }, 1000); done();
      }, "image/png");
    };
    im.onerror = function() { URL.revokeObjectURL(url); done(); };
    im.src = url;
  });
}

/* ---- entry: index.html calls BB.page.render() whenever the page is shown */
function render() {
  ROOT = document.getElementById("bbRoot");
  if (!ROOT) return;
  if (!document.getElementById("bbCss")) { var st = document.createElement("style"); st.id = "bbCss"; st.textContent = BB_CSS; document.head.appendChild(st); }
  var season = g().getSeason();
  if (g().bracketFormat(season).field !== 76) { ROOT.innerHTML = '<p class="pre-note">The Bracket Builder is for the 76-team tournament (2026-27 on). Switch to the current season to use it.</p>'; return; }
  if (!teams().length) { ROOT.innerHTML = '<p class="pre-note">Loading\u2026</p>'; return; }
  if (ST.setupState !== season) {
    if (ST.setupState === "loading:" + season) return;
    ST.setupState = "loading:" + season;
    ROOT.innerHTML = '<p class="pre-note">Loading the tournament sites\u2026</p>';
    fetch(g().dataUrl("bracket_setup.json")).then(function(r) { if (!r.ok) throw 0; return r.json(); })
      .then(function(S) { ST.setup = loadSetup(S); ST.setupState = season; render(); })
      .catch(function() { ST.setupState = "failed"; ROOT.innerHTML = '<p class="pre-note">The Bracket Builder isn\u2019t available for this season yet (no tournament site data).</p>'; });
    return;
  }
  indexTeams();
  if (!ST.shareLoaded) { ST.shareLoaded = true; load(); }
  draw();
}

root.BB = root.BB || {};
root.BB.engine = { loadSetup: loadSetup, buildBracket: buildBracket, seedField: seedField, BracketError: BracketError,
                   Bracketer: Bracketer, BRACKET_ORDER: BRACKET_ORDER, POD_OF: POD_OF };
root.BB.renderSvg = renderSvg;
root.BB.page = { render: render, state: ST };
})(typeof window !== "undefined" ? window : globalThis);
