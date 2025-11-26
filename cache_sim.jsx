import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Cpu, Database, Settings, Play, RotateCcw, Activity, Info, Zap } from 'lucide-react';

// --- Constants & Helpers ---

const ADDR_width = 32; // 32-bit architecture

// specific colors for visualization
const COLORS = {
  hit: 'text-green-600 bg-green-100',
  miss: 'text-red-600 bg-red-100',
  neutral: 'text-gray-600 bg-gray-100',
};

// --- Helper: Address Decomposition ---
const calculateBits = (cacheSizeKB, blockSizeB, ways) => {
  const cacheSizeBytes = cacheSizeKB * 1024;
  const numSets = cacheSizeBytes / (blockSizeB * ways);
  
  const offsetBits = Math.log2(blockSizeB);
  const indexBits = Math.log2(numSets);
  const tagBits = ADDR_width - indexBits - offsetBits;

  return { numSets, offsetBits, indexBits, tagBits };
};

// --- Helper: Format Binary ---
const toBinary = (num, padding) => {
  return (num >>> 0).toString(2).padStart(padding, '0').slice(-padding);
};

// --- Component: Tooltip ---
const Tooltip = ({ text, children }) => (
  <div className="group relative flex flex-col items-center">
    {children}
    <div className="absolute bottom-full mb-2 hidden flex-col items-center group-hover:flex w-48 z-50">
      <span className="relative z-10 p-2 text-xs leading-none text-white whitespace-no-wrap bg-gray-800 shadow-lg rounded-md text-center">
        {text}
      </span>
      <div className="w-3 h-3 -mt-2 rotate-45 bg-gray-800"></div>
    </div>
  </div>
);

export default function CacheSimulator() {
  // --- Configuration State ---
  const [cacheSizeKB, setCacheSizeKB] = useState(4); // KB
  const [blockSizeB, setBlockSizeB] = useState(16); // Bytes
  const [associativity, setAssociativity] = useState(1); // Ways (1 = Direct Mapped)
  
  // --- Timing Constants (for AMAT) ---
  const [hitTime, setHitTime] = useState(1); // Cycles
  const [missPenalty, setMissPenalty] = useState(100); // Cycles

  // --- Simulation State ---
  const [cache, setCache] = useState({}); // { setIndex: [ { tag, lastUsed, valid } ] }
  const [stats, setStats] = useState({ hits: 0, misses: 0, accesses: 0 });
  const [logs, setLogs] = useState([]);
  const [currentStep, setCurrentStep] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  
  // Keep track of time for LRU
  const globalCounter = useRef(0);
  const intervalRef = useRef(null);

  // --- Derived Metrics ---
  const { numSets, offsetBits, indexBits, tagBits } = useMemo(() => 
    calculateBits(cacheSizeKB, blockSizeB, associativity), 
    [cacheSizeKB, blockSizeB, associativity]
  );

  const hitRate = stats.accesses > 0 ? ((stats.hits / stats.accesses) * 100).toFixed(2) : 0;
  const missRate = stats.accesses > 0 ? ((stats.misses / stats.accesses) * 100).toFixed(2) : 0;
  const amat = (parseFloat(hitTime) + (parseFloat(missRate) / 100) * parseFloat(missPenalty)).toFixed(2);

  // --- Reset Simulation ---
  const resetSimulation = () => {
    setCache({});
    setStats({ hits: 0, misses: 0, accesses: 0 });
    setLogs([]);
    globalCounter.current = 0;
    setCurrentStep(0);
    setIsPlaying(false);
  };

  // Ensure reset when config changes
  useEffect(() => {
    resetSimulation();
  }, [cacheSizeKB, blockSizeB, associativity]);

  // --- The Core Logic: Access Memory ---
  const accessMemory = (address) => {
    globalCounter.current += 1;
    const time = globalCounter.current;

    // 1. Decompose Address
    const offsetMask = (1 << offsetBits) - 1;
    const indexMask = ((1 << indexBits) - 1);
    
    // Javascript bitwise operations treat operands as 32-bit signed integers. 
    // We need to be careful with shifting.
    const offset = address & offsetMask;
    const setIndex = (address >>> offsetBits) & indexMask;
    const tag = (address >>> (offsetBits + indexBits));

    // 2. Check Cache
    let currentSet = cache[setIndex] || [];
    // Ensure set is initialized (copy it to avoid mutating state directly yet)
    currentSet = currentSet.map(line => ({...line}));

    const hitIndex = currentSet.findIndex(line => line.valid && line.tag === tag);
    let isHit = false;

    if (hitIndex !== -1) {
      // HIT: Update LRU
      isHit = true;
      currentSet[hitIndex].lastUsed = time;
    } else {
      // MISS: Insert into Set
      const newLine = { valid: true, tag: tag, lastUsed: time, data: `Mem[0x${address.toString(16)}]` };
      
      if (currentSet.length < associativity) {
        // Space available
        currentSet.push(newLine);
      } else {
        // Evict LRU
        let lruIndex = 0;
        let minTime = Infinity;
        currentSet.forEach((line, idx) => {
          if (line.lastUsed < minTime) {
            minTime = line.lastUsed;
            lruIndex = idx;
          }
        });
        currentSet[lruIndex] = newLine;
      }
    }

    // 3. Update State
    const newStats = {
      accesses: stats.accesses + 1,
      hits: stats.hits + (isHit ? 1 : 0),
      misses: stats.misses + (isHit ? 0 : 1)
    };

    const newLog = {
      id: globalCounter.current,
      address: address,
      binary: toBinary(address, 32),
      tag, setIndex, offset,
      isHit
    };

    setCache(prev => ({ ...prev, [setIndex]: currentSet }));
    setStats(newStats);
    setLogs(prev => [newLog, ...prev].slice(0, 20)); // Keep last 20 logs
    return newLog;
  };

  // --- Workload Generator ---
  // Simulates locality by favoring addresses near the previous one
  const generateNextAddress = () => {
    const localityProb = 0.8; // 80% chance to be near previous address
    const lastLog = logs[0];
    let baseAddr = lastLog ? lastLog.address : 0x00FF2A00;

    if (Math.random() < localityProb) {
      // Spatial locality: +/- 64 bytes
      const delta = Math.floor(Math.random() * 128) - 64;
      return Math.abs(baseAddr + delta);
    } else {
      // Random jump (Temporal locality chance or completely new area)
      return Math.floor(Math.random() * 0xFFFFFF);
    }
  };

  const stepSimulation = () => {
    const addr = generateNextAddress();
    accessMemory(addr);
  };

  // --- Auto Play Effect ---
  useEffect(() => {
    if (isPlaying) {
      intervalRef.current = setInterval(stepSimulation, 100);
    } else {
      clearInterval(intervalRef.current);
    }
    return () => clearInterval(intervalRef.current);
  }, [isPlaying, cache, stats]); // Dependencies ensure fresh state access inside interval

  // --- Visualization Helpers ---
  const getWayClass = (isActive) => 
    `w-full h-8 border rounded flex items-center justify-center text-xs transition-all duration-300 ${isActive ? 'bg-indigo-500 border-indigo-600 text-white shadow-md scale-105' : 'bg-gray-50 border-gray-200 text-gray-400'}`;

  // We only visualize the active set for the latest access to keep DOM light
  const activeSetIndex = logs.length > 0 ? logs[0].setIndex : null;
  const activeSetData = activeSetIndex !== null && cache[activeSetIndex] ? cache[activeSetIndex] : [];

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8 font-sans text-slate-800">
      
      {/* Header */}
      <div className="max-w-6xl mx-auto mb-8 flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-900 flex items-center gap-3">
            <Cpu className="w-8 h-8 text-indigo-600" />
            Cache Performance Model
          </h1>
          <p className="text-slate-500 mt-1">Interactive simulation of Direct Mapped, N-Way, and Fully Associative caches.</p>
        </div>
        <div className="flex gap-3">
          <button 
            onClick={() => setIsPlaying(!isPlaying)}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-colors ${isPlaying ? 'bg-amber-100 text-amber-700 hover:bg-amber-200' : 'bg-indigo-600 text-white hover:bg-indigo-700'}`}
          >
            {isPlaying ? <span className="flex items-center gap-2">Pause</span> : <span className="flex items-center gap-2"><Play size={16} /> Run Stream</span>}
          </button>
          <button 
            onClick={stepSimulation}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 font-medium"
            disabled={isPlaying}
          >
            Step Once
          </button>
          <button 
            onClick={resetSimulation}
            className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 font-medium text-slate-600"
          >
            <RotateCcw size={16} /> Reset
          </button>
        </div>
      </div>

      <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* LEFT COLUMN: Configuration */}
        <div className="lg:col-span-3 space-y-6">
          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200">
            <div className="flex items-center gap-2 mb-4 text-slate-900 font-semibold">
              <Settings size={18} /> Configuration
            </div>
            
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Cache Size</label>
                <select 
                  value={cacheSizeKB} 
                  onChange={(e) => setCacheSizeKB(parseInt(e.target.value))}
                  className="w-full p-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value={1}>1 KB</option>
                  <option value={4}>4 KB</option>
                  <option value={16}>16 KB</option>
                  <option value={32}>32 KB</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Block Size</label>
                <select 
                  value={blockSizeB} 
                  onChange={(e) => setBlockSizeB(parseInt(e.target.value))}
                  className="w-full p-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value={16}>16 Bytes</option>
                  <option value={32}>32 Bytes</option>
                  <option value={64}>64 Bytes</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Associativity</label>
                <select 
                  value={associativity} 
                  onChange={(e) => setAssociativity(parseInt(e.target.value))}
                  className="w-full p-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value={1}>Direct Mapped (1-way)</option>
                  <option value={2}>2-Way Set Associative</option>
                  <option value={4}>4-Way Set Associative</option>
                  <option value={8}>8-Way Set Associative</option>
                </select>
              </div>
            </div>
          </div>

          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200">
            <div className="flex items-center gap-2 mb-4 text-slate-900 font-semibold">
               <Database size={18} /> Address Structure
            </div>
            <div className="space-y-3">
              <Tooltip text="Used to identify the specific group of blocks where data might be stored.">
                <div className="flex justify-between items-center text-sm">
                  <span className="text-slate-600">Index Bits:</span>
                  <span className="font-mono bg-blue-100 text-blue-800 px-2 py-0.5 rounded">{indexBits}</span>
                </div>
              </Tooltip>
              <Tooltip text="Used to verify if the cache block holds the requested address.">
                <div className="flex justify-between items-center text-sm">
                  <span className="text-slate-600">Tag Bits:</span>
                  <span className="font-mono bg-purple-100 text-purple-800 px-2 py-0.5 rounded">{tagBits}</span>
                </div>
              </Tooltip>
              <Tooltip text="Used to select the specific byte within the cache block.">
                <div className="flex justify-between items-center text-sm">
                  <span className="text-slate-600">Offset Bits:</span>
                  <span className="font-mono bg-green-100 text-green-800 px-2 py-0.5 rounded">{offsetBits}</span>
                </div>
              </Tooltip>
              <div className="pt-3 border-t border-slate-100 mt-2">
                <div className="flex justify-between items-center text-sm">
                  <span className="text-slate-600 font-medium">Total Sets:</span>
                  <span className="font-mono font-bold">{numSets}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* CENTER COLUMN: Metrics & Visualization */}
        <div className="lg:col-span-6 space-y-6">
          {/* Metrics Cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 flex flex-col items-center justify-center">
              <span className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Accesses</span>
              <span className="text-2xl font-bold text-slate-800">{stats.accesses}</span>
            </div>
            <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 flex flex-col items-center justify-center">
              <span className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Hit Rate</span>
              <span className="text-2xl font-bold text-green-600">{hitRate}%</span>
            </div>
            <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 flex flex-col items-center justify-center">
              <span className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Miss Rate</span>
              <span className="text-2xl font-bold text-red-600">{missRate}%</span>
            </div>
            <div className="bg-indigo-50 p-4 rounded-xl shadow-sm border border-indigo-100 flex flex-col items-center justify-center relative overflow-hidden">
              <span className="text-xs font-bold text-indigo-400 uppercase tracking-wider mb-1 relative z-10">AMAT</span>
              <span className="text-2xl font-bold text-indigo-700 relative z-10">{amat} <span className="text-xs font-normal">cycles</span></span>
              <Activity className="absolute -bottom-2 -right-2 w-16 h-16 text-indigo-100 z-0" />
            </div>
          </div>

          {/* AMAT Config */}
          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200">
            <h3 className="font-semibold text-slate-900 mb-4 flex items-center gap-2">
              <Zap size={18} className="text-yellow-500" />
              AMAT Parameters
            </h3>
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="block text-xs font-bold uppercase text-slate-500 mb-1">L1 Hit Time (Cycles)</label>
                <input 
                  type="number" 
                  min="1"
                  value={hitTime}
                  onChange={(e) => setHitTime(e.target.value)}
                  className="w-full p-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Miss Penalty (Cycles)</label>
                <input 
                  type="number" 
                  min="1"
                  value={missPenalty}
                  onChange={(e) => setMissPenalty(e.target.value)}
                  className="w-full p-2 border border-slate-300 rounded-md text-sm"
                />
              </div>
            </div>
            <div className="text-xs text-slate-500 bg-slate-50 p-3 rounded border border-slate-100 italic">
              AMAT = Hit Time + (Miss Rate × Miss Penalty)
            </div>
          </div>

          {/* Visualization of Last Access */}
          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200 min-h-[200px]">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-semibold text-slate-900">Set Inspector</h3>
              {activeSetIndex !== null && <span className="text-xs font-mono bg-slate-100 px-2 py-1 rounded">Set Index: {activeSetIndex}</span>}
            </div>
            
            {activeSetIndex === null ? (
              <div className="h-32 flex items-center justify-center text-slate-400 text-sm">
                Run simulation to visualize cache ways
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex justify-between text-xs text-slate-400 mb-1 px-1">
                  <span>Way 0</span>
                  <span>Way {associativity - 1}</span>
                </div>
                <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${associativity}, minmax(0, 1fr))` }}>
                  {Array.from({ length: associativity }).map((_, idx) => {
                    const block = activeSetData[idx];
                    return (
                      <div 
                        key={idx} 
                        className={`
                          relative aspect-square rounded-lg border-2 flex flex-col items-center justify-center p-2 transition-all
                          ${block ? (block.tag === logs[0].tag ? 'border-green-500 bg-green-50' : 'border-indigo-200 bg-indigo-50') : 'border-slate-100 bg-slate-50 border-dashed'}
                        `}
                      >
                        {block ? (
                          <>
                            <span className="text-[10px] uppercase text-slate-400 mb-1">Tag</span>
                            <span className="font-mono font-bold text-slate-700 text-sm">{block.tag.toString(16)}</span>
                            {block.tag === logs[0].tag && (
                              <span className="absolute -top-2 -right-2 bg-green-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full shadow-sm">HIT</span>
                            )}
                          </>
                        ) : (
                          <span className="text-xs text-slate-300">Empty</span>
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-slate-500 mt-4 text-center">
                  Visualizing the content of the Set currently being accessed (Index {activeSetIndex}). 
                  <br/>Green highlight indicates a tag match (Hit).
                </p>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Log */}
        <div className="lg:col-span-3">
          <div className="bg-white rounded-xl shadow-sm border border-slate-200 h-full max-h-[600px] flex flex-col">
            <div className="p-4 border-b border-slate-100 flex items-center gap-2 font-semibold text-slate-900">
              <Activity size={18} /> Access Log
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-2">
              {logs.length === 0 ? (
                <div className="text-center py-10 text-slate-400 text-sm">No accesses yet</div>
              ) : (
                logs.map((log) => (
                  <div key={log.id} className="bg-slate-50 p-3 rounded border border-slate-100 text-xs hover:bg-slate-100 transition-colors">
                    <div className="flex justify-between items-center mb-2">
                      <span className="font-mono text-slate-600 font-bold">0x{log.address.toString(16).toUpperCase()}</span>
                      <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${log.isHit ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                        {log.isHit ? 'HIT' : 'MISS'}
                      </span>
                    </div>
                    
                    {/* Bit Visualization */}
                    <div className="flex w-full h-4 mb-1 rounded overflow-hidden opacity-80">
                      <div className="bg-purple-200 h-full" style={{ width: `${(tagBits/32)*100}%` }} title={`Tag: ${log.tag}`} />
                      <div className="bg-blue-200 h-full" style={{ width: `${(indexBits/32)*100}%` }} title={`Index: ${log.setIndex}`} />
                      <div className="bg-green-200 h-full" style={{ width: `${(offsetBits/32)*100}%` }} title={`Offset: ${log.offset}`} />
                    </div>
                    <div className="flex justify-between text-[10px] text-slate-400">
                      <span>Tag</span>
                      <span>Idx: {log.setIndex}</span>
                      <span>Off</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
