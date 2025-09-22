import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Settings, ChartData, SMCAnalysisResult, BacktestResults, OptimizerSettings, OptimizationResults, ExecutedTrade, TradeSignal, Candle, OrderStatus, Drawing } from './types';
import Controls from './components/Controls';
import ChartContainer, { ChartHandle } from './components/ChartContainer';
import ResultsPanel from './components/ResultsPanel';
import { 
    fetchAllData, analyzeSMC, runBacktest, runOptimizer, 
    sendTelegramNotification, sendOrderToCoinEx, fetchCurrentPrice,
    sendOrderToBinance, retry, resampleCandles, 
    fetchLatestCandles, formatSignalTimestamp, getUTCOffset,
    intervalToSeconds, sendDiscordNotification, 
    broadcastNewSignal, broadcastTradeResult
} from './services/smcService';
import { Time } from 'lightweight-charts';
import * as xlsx from 'xlsx';


const formatDate = (date: Date): string => {
    return date.toISOString().split('T')[0];
};

const today = new Date();
const oneMonthAgo = new Date();
oneMonthAgo.setMonth(today.getMonth() - 1);

const DEFAULT_OPTIMIZER_SETTINGS: OptimizerSettings = {
    htfSwingLookback: { enabled: false, start: 3, end: 10, step: 1 },
    ltfChochLookback: { enabled: false, start: 2, end: 7, step: 1 },
    discountZone: { enabled: false, start: 0.4, end: 0.7, step: 0.1 },
    rrRatio: { enabled: false, start: 2, end: 5, step: 0.5 },
    targetMetric: 'netProfitPercent',
};

const DEFAULT_SETTINGS: Settings = {
    marketType: 'crypto',
    dataSource: 'binance',
    symbol: 'BTCUSDT.P',
    startDate: formatDate(oneMonthAgo),
    endDate: formatDate(today),
    useProxy: false,
    theme: 'dark',
    timezone: 'Asia/Tehran',
    htfInterval: '1h',
    mtfInterval: '15m',
    ltfInterval: '1m',
    entryModel: 'liquidity_sweep',
    htfSwingLookback: 5,
    ltfChochLookback: 3,
    discountZone: 0.5,
    usePdlPdhLiquidity: true,
    useAsianRange: true,
    asianStartTime: '00:00',
    asianEndTime: '08:00',
    useVolumeInflowFilter: true,
    volumeLookbackPeriod: 20,
    volumeMultiplier: 2,
    useFvgFilter: true,
    useLiquiditySweepFvgFilter: true,
    useAiStopLoss: false,
    useLiquiditySweepFilter: false,
    useConfluenceFilter: true,
    confluenceProximityPercent: 0.05,
    useMtfCandlestickFilter: false,
    mtfCandlestickPatterns: ['engulfing', 'hammer'],
    useLtfCandlestickFilter: false,
    ltfCandlestickPatterns: ['engulfing', 'hammer'],
    useAdxFilter: false,
    adxPeriod: 14,
    adxThreshold: 25,
    initialCapital: 200,
    orderSizePercent: 3,
    rrRatio: 4,
    commissionPercent: 0.03,
    filterByCommission: true,
    slType: 'structure',
    slBufferPercent: 0,
    fixedSlValue: 0.3,
    atrPeriod: 14,
    atrMultiplier: 2,
    leverage: 10,
    leverageType: 'dynamic',
    useMaxDailyLossesFilter: false,
    maxDailyLosses: 2,
    useMaxConsecutiveLossesFilter: false,
    maxConsecutiveLosses: 3,
    maxSignalAgeCandles: 5,
    signalOnCandleClose: true,
    telegramEnabled: true,
    telegramToken: '8236486211:AAG3VE9kCsmysgH5tJlI_bPehwWRag4D_T0',
    telegramChatId: '@masaud1363',
    discordEnabled: true,
    discordWebhookUrl: 'https://discord.com/api/webhooks/1416704982542979072/zyDL4cYWg1oLU6v8Yd9UtvzESDvHfUiFG6UciaguX6IRn2DQPdRvKBNCBkkgNHENV28L',
    orderExecutionExchange: 'coinex',
    coinexAccessId: '44C11C48D9D2441C966D1115DB87690C',
    coinexSecretKey: '98EB3F0BB502D364CD9F9FB4513AD55FF57196C7502F6C63',
    useCoinExTestnet: false,
    binanceAccessId: '',
    binanceSecretKey: '',
    useBinanceTestnet: false,
    optimizerSettings: DEFAULT_OPTIMIZER_SETTINGS,
};

const getSignalEventHash = (signal: TradeSignal) => `${signal.triggerTime}-${signal.type}-${signal.entryPrice.toFixed(5)}`;
const getTradeId = (trade: ExecutedTrade) => `${trade.signalTime}-${trade.type}-${trade.entryPrice.toFixed(5)}`;

const App: React.FC = () => {
    const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
    const [draftSettings, setDraftSettings] = useState<Settings>(DEFAULT_SETTINGS);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    
    const [chartData, setChartData] = useState<ChartData | null>(null);
    const [analysisData, setAnalysisData] = useState<ChartData | null>(null);

    const [smcResult, setSMCResult] = useState<SMCAnalysisResult | null>(null);
    const [backtestResults, setBacktestResults] = useState<BacktestResults | null>(null);
    const [initialBacktestResults, setInitialBacktestResults] = useState<BacktestResults | null>(null);
    const [optimizerResults, setOptimizerResults] = useState<OptimizationResults | null>(null);
    const [isOptimizing, setIsOptimizing] = useState(false);
    
    const [isReplayMode, setIsReplayMode] = useState(false);
    const [isWaitingForReplayStart, setIsWaitingForReplayStart] = useState(false);
    const [replayCandleData, setReplayCandleData] = useState<Candle[]>([]);
    const [replayIndex, setReplayIndex] = useState(0);
    const [isPlaying, setIsPlaying] = useState(false);
    const [replaySpeedMultiplier, setReplaySpeedMultiplier] = useState(1);
    
    const [isLiveMode, setIsLiveMode] = useState(false);
    const [orderStatuses, setOrderStatuses] = useState<OrderStatus[]>([]);

    const [forexData, setForexData] = useState<{ ask: Candle[], bid: Candle[] } | null>(null);
    
    const [isControlsCollapsed, setIsControlsCollapsed] = useState(false);
    const [resultsPanelHeight, setResultsPanelHeight] = useState(300);

    const chartHandle = useRef<ChartHandle>(null);
    const liveSignalHashesRef = useRef<Set<string>>(new Set());
    const closedTradesRef = useRef<Set<string>>(new Set());
    
    // Refs to hold the latest state for intervals/timeouts to avoid stale closures
    const settingsRef = useRef(settings);
    const chartDataRef = useRef(chartData);
    const isLiveModeRef = useRef(isLiveMode);
    const updateLiveDataRef = useRef<() => Promise<void>>(() => Promise.resolve());

    useEffect(() => { settingsRef.current = settings; }, [settings]);
    useEffect(() => { chartDataRef.current = chartData; }, [chartData]);
    useEffect(() => { isLiveModeRef.current = isLiveMode; }, [isLiveMode]);


    const handleDraftSettingsChange = useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => {
        setDraftSettings(prev => ({ ...prev, [key]: value }));
    }, []);
    
    const handleToggleControlsCollapse = useCallback(() => {
        setIsControlsCollapsed(prev => !prev);
    }, []);

    const handleResultsPanelHeightChange = useCallback((newHeight: number) => {
        setResultsPanelHeight(newHeight);
    }, []);

    const handleApplySettings = useCallback(() => {
        setSettings(draftSettings);
    }, [draftSettings]);

    useEffect(() => {
        let dataToProcess: ChartData | null = null;
        if (settings.marketType === 'forex' && forexData) {
            const start = new Date(settings.startDate);
            start.setDate(start.getDate() - 1);
            const startDate = start.getTime();
            const end = new Date(settings.endDate);
            end.setHours(23, 59, 59, 999);
            const endDate = end.getTime();
            const filteredAsk = forexData.ask.filter(c => (c.time as number) * 1000 >= startDate && (c.time as number) * 1000 <= endDate);
            if(filteredAsk.length === 0) {
                setError("No data available in the uploaded file for the selected date range.");
                setAnalysisData({ htf: [], mtf: [], ltf: [] });
                setBacktestResults(null);
                setSMCResult(null);
                return;
            }
            dataToProcess = {
                htf: resampleCandles(filteredAsk, intervalToSeconds(settings.htfInterval)),
                mtf: resampleCandles(filteredAsk, intervalToSeconds(settings.mtfInterval)),
                ltf: resampleCandles(filteredAsk, intervalToSeconds(settings.ltfInterval)),
            };
        } else if (settings.marketType === 'crypto' && chartData) {
            dataToProcess = chartData;
        }

        if (dataToProcess && settings) {
            const run = async () => {
                setIsLoading(true);
                setError(null);
                try {
                    const analysis = await analyzeSMC(dataToProcess!, settings);
                    setSMCResult(analysis);

                    const userStartDate = new Date(settings.startDate).getTime();

                    const displayData: ChartData = {
                        htf: dataToProcess!.htf.filter(c => (c.time as number) * 1000 >= userStartDate),
                        mtf: dataToProcess!.mtf.filter(c => (c.time as number) * 1000 >= userStartDate),
                        ltf: dataToProcess!.ltf.filter(c => (c.time as number) * 1000 >= userStartDate),
                    };
                    setAnalysisData(displayData);

                    const backtestLtfData = dataToProcess!.ltf.filter(c => (c.time as number) * 1000 >= userStartDate);
                    
                    let bidAskForBacktest;
                    if (settings.marketType === 'forex' && forexData) {
                         bidAskForBacktest = {
                            ask: forexData.ask.filter(c => (c.time as number) * 1000 >= userStartDate),
                            bid: forexData.bid.filter(c => (c.time as number) * 1000 >= userStartDate),
                         }
                    }

                    const backtest = runBacktest(backtestLtfData, analysis.trades, settings, undefined, bidAskForBacktest);
                    setBacktestResults(backtest);
                } catch (e: any) {
                    setError(e.message);
                    console.error("Analysis or Backtest failed:", e);
                } finally {
                    setIsLoading(false);
                }
            };
            run();
        }
    }, [chartData, settings, forexData]);

    const handleRun = useCallback(async () => {
        setIsLoading(true);
        setError(null);
        setOptimizerResults(null);
        setForexData(null);
        setChartData(null);
        setAnalysisData(null);
        setBacktestResults(null);

        try {
            const data = await fetchAllData(settings);
            setChartData(data);
        } catch (e: any) {
            setError(e.message);
            console.error("Fetch data failed:", e);
            setIsLoading(false);
        }
    }, [settings]);

    useEffect(() => {
        if (settings.marketType === 'crypto') {
            handleRun();
        }
    }, []);

    useEffect(() => {
        document.documentElement.className = settings.theme;
    }, [settings.theme]);

    const handleOptimizerSettingsChange = useCallback(<K extends keyof OptimizerSettings>(key: K, value: OptimizerSettings[K]) => {
        setOptimizerResults(null);
        setDraftSettings(prev => ({
            ...prev,
            optimizerSettings: { ...prev.optimizerSettings, [key]: value }
        }));
    }, []);

    const handleRunOptimizer = useCallback(async () => {
        if (!chartData) {
            setError("Please fetch data first before running the optimizer.");
            return;
        }
        setIsOptimizing(true);
        setError(null);
        setOptimizerResults(null);
        try {
            const results = await runOptimizer(chartData, settings, draftSettings.optimizerSettings);
            setOptimizerResults(results);
        } catch (e: any) {
            setError(e.message);
        } finally {
            setIsOptimizing(false);
        }
    }, [chartData, settings, draftSettings.optimizerSettings]);
    
    const parseExcelData = (file: File): Promise<Candle[]> => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const data = e.target?.result;
                    const workbook = xlsx.read(data, { type: 'binary' });
                    const sheetName = workbook.SheetNames[0];
                    const worksheet = workbook.Sheets[sheetName];
                    const json: any[] = xlsx.utils.sheet_to_json(worksheet, { header: 1 });
                    
                    const candles: Candle[] = json
                        .slice(1)
                        .map(row => {
                            const excelDate = parseFloat(row[0]);
                            const jsDate = new Date(Math.round((excelDate - 25569) * 86400 * 1000));
                            return {
                                time: (jsDate.getTime() / 1000) as Time,
                                open: parseFloat(row[1]),
                                high: parseFloat(row[2]),
                                low: parseFloat(row[3]),
                                close: parseFloat(row[4]),
                                volume: row[5] ? parseFloat(row[5]) : 0
                            };
                        })
                        .filter(c => c.time && !isNaN(c.open) && !isNaN(c.high) && !isNaN(c.low) && !isNaN(c.close))
                        .sort((a, b) => (a.time as number) - (b.time as number));
                    
                    resolve(candles);
                } catch (err) {
                    reject(err);
                }
            };
            reader.onerror = (err) => reject(err);
            reader.readAsBinaryString(file);
        });
    };

    const onAskFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        setIsLoading(true);
        setError(null);
        try {
            const askData = await parseExcelData(file);
            setForexData(prev => ({ ...prev, ask: askData, bid: prev?.bid || askData }));
        } catch (err) {
            setError("Failed to parse ASK data file. Please check format.");
            console.error(err);
        } finally {
            setIsLoading(false);
        }
    };

    const onBidFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        setIsLoading(true);
        setError(null);
        try {
            const bidData = await parseExcelData(file);
            setForexData(prev => ({ ...prev, ask: prev?.ask || bidData, bid: bidData }));
        } catch (err) {
            setError("Failed to parse BID data file. Please check format.");
            console.error(err);
        } finally {
            setIsLoading(false);
        }
    };
    
    const handleStartReplay = () => {
        if (!analysisData?.ltf || analysisData.ltf.length === 0) {
            setError("No data available to start replay.");
            return;
        }
        setIsReplayMode(true);
        setIsWaitingForReplayStart(true);
    };

    const handleReplayStartClick = (startTime: Time) => {
        if (!analysisData?.ltf) return;
        
        const startIndex = analysisData.ltf.findIndex(c => c.time >= startTime);
        if (startIndex === -1) {
            setError("Could not find a starting point for replay.");
            return;
        }

        const initialCandles = analysisData.ltf.slice(0, startIndex);
        setReplayCandleData(initialCandles);
        setReplayIndex(startIndex);
        setIsWaitingForReplayStart(false);
    };

    const handleReplayNext = () => {
        if (!analysisData?.ltf || replayIndex >= analysisData.ltf.length) {
            setIsPlaying(false);
            return;
        }
        setReplayCandleData(prev => [...prev, analysisData.ltf[replayIndex]]);
        setReplayIndex(prev => prev + 1);
    };

    const handlePlayPause = () => setIsPlaying(prev => !prev);
    const handleExitReplay = () => {
        setIsReplayMode(false);
        setIsWaitingForReplayStart(false);
        setIsPlaying(false);
        setReplayCandleData([]);
        setReplayIndex(0);
        setAnalysisData(analysisData);
    };
    const handleSpeedChange = (multiplier: number) => setReplaySpeedMultiplier(multiplier);
    const handleJumpTo = (index: number) => {
         if (!analysisData?.ltf || index < 0 || index >= analysisData.ltf.length) return;
         setReplayCandleData(analysisData.ltf.slice(0, index));
         setReplayIndex(index);
    };

    useEffect(() => {
        if (isPlaying) {
            const intervalId = setInterval(handleReplayNext, 1000 / replaySpeedMultiplier);
            return () => clearInterval(intervalId);
        }
    }, [isPlaying, replaySpeedMultiplier, handleReplayNext]);

    useEffect(() => {
        if (isReplayMode && replayCandleData.length > 0) {
             setAnalysisData(prev => ({...prev!, ltf: replayCandleData}));
        }
    }, [replayCandleData, isReplayMode]);

    const addOrderStatus = (status: Omit<OrderStatus, 'id' | 'timestamp'>) => {
        const newStatus = { ...status, id: Date.now().toString(), timestamp: Date.now() };
        setOrderStatuses(prev => [...prev, newStatus]);
        return newStatus.id;
    };
    const updateOrderStatus = (id: string, status: Partial<OrderStatus>) => {
        setOrderStatuses(prev => prev.map(s => s.id === id ? { ...s, ...status } : s));
    };

    const handleToggleLiveMode = () => {
        const turningOn = !isLiveMode;
        if (turningOn) {
            liveSignalHashesRef.current.clear();
            if (backtestResults) {
                const historicalClosedTradeIds = new Set<string>();
                backtestResults.trades.forEach(trade => {
                    if (trade.outcome !== 'Open') {
                        historicalClosedTradeIds.add(getTradeId(trade));
                    }
                });
                closedTradesRef.current = historicalClosedTradeIds;
            } else {
                 closedTradesRef.current.clear();
            }
            setInitialBacktestResults(backtestResults);
        } else {
            setInitialBacktestResults(null);
            liveSignalHashesRef.current.clear();
            closedTradesRef.current.clear();
        }
        setIsLiveMode(turningOn);
    };

    const checkAndExecuteSignal = useCallback(async (signal: TradeSignal) => {
        const signalHash = getSignalEventHash(signal);
        if (liveSignalHashesRef.current.has(signalHash)) return;
        
        liveSignalHashesRef.current.add(signalHash);
        
        const currentPrice = await retry(() => fetchCurrentPrice(settings.dataSource, settings.symbol, settings.useProxy), 3, 1000);
        let finalSignal = { ...signal };
        let priceAdjustmentMessage = '';
        if (currentPrice) {
            const entryDiffPercent = Math.abs(currentPrice - signal.entryPrice) / signal.entryPrice * 100;
            if (entryDiffPercent > 0.5) {
                priceAdjustmentMessage = `<i>Entry price adjusted from ${signal.entryPrice.toFixed(4)} to market ${currentPrice.toFixed(4)}.</i>\n`;
                const risk = Math.abs(signal.entryPrice - signal.stopLoss);
                const isBullish = signal.type === 'Bullish';
                finalSignal.entryPrice = currentPrice;
                finalSignal.stopLoss = isBullish ? currentPrice - risk : currentPrice + risk;
                finalSignal.takeProfit = isBullish ? currentPrice + (risk * settings.rrRatio) : currentPrice - (risk * settings.rrRatio);
            }
        }
        
        const currentEquity = backtestResults?.finalEquity || settings.initialCapital;
        
        await broadcastNewSignal(finalSignal, settings, currentEquity, priceAdjustmentMessage);
        
        if (settings.orderExecutionExchange !== 'none') {
            const orderId = addOrderStatus({ symbol: settings.symbol, type: signal.type, status: 'sending', message: `Sending to ${settings.orderExecutionExchange}...` });
            const result = settings.orderExecutionExchange === 'coinex' 
                ? await sendOrderToCoinEx(finalSignal, settings, currentEquity)
                : await sendOrderToBinance(finalSignal, settings, currentEquity);
            if(result) updateOrderStatus(orderId, { status: result.success ? 'success' : 'error', message: result.description || 'Done.' });
        }
    }, [settings, backtestResults]);
    
    const onSendLiveTestSignal = async () => {
        if (!analysisData?.ltf || analysisData.ltf.length === 0 || !backtestResults) {
            setError("No chart data available to create a live test signal.");
            return;
        }
        const lastCandle = analysisData.ltf[analysisData.ltf.length - 1];
        const testSignal: TradeSignal = {
            type: 'Bullish',
            entryTime: lastCandle.time,
            triggerTime: lastCandle.time,
            entryPrice: lastCandle.close * 0.998,
            stopLoss: lastCandle.close * 0.995,
            takeProfit: lastCandle.close * 1.007,
        };

        const newExecutedTrade: ExecutedTrade = {
            signalTime: testSignal.entryTime,
            entryTime: testSignal.triggerTime,
            exitTime: null,
            entryPrice: testSignal.entryPrice,
            exitPrice: null,
            outcome: 'Open',
            pnl: 0,
            equity: backtestResults.finalEquity,
            type: testSignal.type,
            slPrice: testSignal.stopLoss,
            tpPrice: testSignal.takeProfit,
            returnOnEquityPercent: 0,
            leverage: 0,
        };
        setSMCResult(prev => prev ? { ...prev, trades: [...prev.trades, testSignal] } : prev);
        setBacktestResults(prev => prev ? { ...prev, trades: [...prev.trades, newExecutedTrade] } : prev);

        await checkAndExecuteSignal(testSignal);
    };
    
    const updateLiveData = useCallback(async () => {
        const currentChartData = chartDataRef.current;
        const currentBacktestResults = backtestResults;
        const currentSettings = settingsRef.current;
        if (!currentChartData || !currentBacktestResults) return;
    
        try {
            const latestCandles = await fetchLatestCandles(currentSettings.symbol, currentSettings.ltfInterval, 500, currentSettings.dataSource, currentSettings.useProxy);
            if (latestCandles.length === 0) return;
    
            const updatedLtf = [...currentChartData.ltf];
            latestCandles.forEach(candle => {
                const index = updatedLtf.findIndex(c => c.time === candle.time);
                if (index !== -1) updatedLtf[index] = candle; else updatedLtf.push(candle);
            });
            updatedLtf.sort((a, b) => (a.time as number) - (b.time as number));
    
            setChartData(prev => prev ? { ...prev, ltf: updatedLtf } : null);
    
            const windowSize = 1000;
            const htfLookbackRequirement = currentSettings.htfSwingLookback * 2 + 1;
            const historicalBuffer = 100;
            const ltfFullWindow = updatedLtf.slice(Math.max(0, updatedLtf.length - windowSize));
            if (ltfFullWindow.length === 0) return;
            const processingStartTime = ltfFullWindow[0].time;
    
            let mtfStartIndex = currentChartData.mtf.findIndex(c => c.time >= processingStartTime);
            if (mtfStartIndex === -1) mtfStartIndex = currentChartData.mtf.length;
            mtfStartIndex = Math.max(0, mtfStartIndex - historicalBuffer);
    
            let htfStartIndex = currentChartData.htf.findIndex(c => c.time >= processingStartTime);
            if (htfStartIndex === -1) htfStartIndex = currentChartData.htf.length;
            htfStartIndex = Math.max(0, htfStartIndex - (htfLookbackRequirement + historicalBuffer));
    
            const ltfForSignals = currentSettings.signalOnCandleClose && ltfFullWindow.length > 1
                ? ltfFullWindow.slice(0, -1)
                : ltfFullWindow;
                
            const dataForSignalAnalysis: ChartData = {
                htf: currentChartData.htf.slice(htfStartIndex),
                mtf: currentChartData.mtf.slice(mtfStartIndex),
                ltf: ltfForSignals,
            };
            const newAnalysis = await analyzeSMC(dataForSignalAnalysis, currentSettings);
    
            setSMCResult(prevSMCResult => {
                if (!isLiveModeRef.current || !prevSMCResult) {
                    return newAnalysis;
                }
                const getDrawingKey = (d: Drawing) => {
                    if (d.type === 'POI') return `${d.type}-${d.data.startTime}-${d.data.top}-${d.data.bottom}`;
                    return `${d.type}-${d.data.time}-${d.data.price}`;
                };
                const drawingMap = new Map<string, Drawing>();
                [...(prevSMCResult.drawings || []), ...newAnalysis.drawings].forEach(d => drawingMap.set(getDrawingKey(d), d));
                return { ...newAnalysis, drawings: Array.from(drawingMap.values()) };
            });
    
            const openTrade = currentBacktestResults.trades.find(t => t.outcome === 'Open');
            let signalsForBacktest = newAnalysis.trades;
            let ltfForBacktest = ltfFullWindow;
    
            if (openTrade) {
                const openTradeSignal: TradeSignal = {
                    entryTime: openTrade.signalTime,
                    triggerTime: openTrade.signalTime,
                    entryPrice: openTrade.entryPrice,
                    stopLoss: openTrade.slPrice,
                    takeProfit: openTrade.tpPrice,
                    type: openTrade.type,
                };
                if (!signalsForBacktest.some(s => s.entryTime === openTradeSignal.entryTime)) {
                     signalsForBacktest.unshift(openTradeSignal);
                }
                const startIndex = updatedLtf.findIndex(c => c.time >= openTrade.entryTime!);
                if (startIndex !== -1) {
                    ltfForBacktest = updatedLtf.slice(startIndex);
                }
            }
    
            const windowStartTime = ltfForBacktest.length > 0 ? ltfForBacktest[0].time : Infinity;
            const tradesBeforeWindow = currentBacktestResults.trades.filter(t => t.exitTime && t.exitTime < windowStartTime);
            
            const lastTradeBeforeWindow = [...tradesBeforeWindow].sort((a,b) => (b.exitTime as number) - (a.exitTime as number))[0];
            const equityAtWindowStart = lastTradeBeforeWindow 
                ? lastTradeBeforeWindow.equity 
                : (initialBacktestResults?.finalEquity || currentSettings.initialCapital);
    
            const newBacktest = runBacktest(ltfForBacktest, signalsForBacktest, currentSettings, equityAtWindowStart);
    
            const mergedTrades = [...tradesBeforeWindow, ...newBacktest.trades];
            const uniqueMergedTrades = Array.from(new Map(mergedTrades.map(t => [getTradeId(t), t])).values());
            const finalBacktestResult = { ...newBacktest, trades: uniqueMergedTrades };
    
            setBacktestResults(finalBacktestResult);
    
            for (const signal of newAnalysis.trades) {
                const signalAgeSeconds = (Date.now() / 1000) - (signal.entryTime as number);
                const maxAgeSeconds = currentSettings.maxSignalAgeCandles * intervalToSeconds(currentSettings.ltfInterval);
                if (signalAgeSeconds < maxAgeSeconds) {
                    await checkAndExecuteSignal(signal);
                }
            }
    
            const closedTrades = finalBacktestResult.trades.filter(t => t.outcome !== 'Open');
            for (const trade of closedTrades) {
                const tradeId = getTradeId(trade);
                if (!closedTradesRef.current.has(tradeId)) {
                    await broadcastTradeResult(trade, currentSettings);
                    closedTradesRef.current.add(tradeId);
                }
            }
    
        } catch (error) {
            console.error("Live update failed:", error);
        }
    }, [backtestResults, checkAndExecuteSignal, initialBacktestResults]);

    useEffect(() => { updateLiveDataRef.current = updateLiveData; }, [updateLiveData]);
    
    useEffect(() => {
        if (!isLiveMode) return;
        const priceTickerInterval = setInterval(async () => {
            if (!isLiveModeRef.current) return;
            try {
                const currentSettings = settingsRef.current;
                const price = await fetchCurrentPrice(currentSettings.dataSource, currentSettings.symbol, currentSettings.useProxy);
                const currentChartData = chartDataRef.current;
                if (!currentChartData?.ltf || currentChartData.ltf.length === 0) return;

                if (price !== null) {
                    const lastCandle = currentChartData.ltf[currentChartData.ltf.length - 1];
                    const updatedCandle: Candle = { ...lastCandle, close: price, high: Math.max(lastCandle.high, price), low: Math.min(lastCandle.low, price) };
                    chartHandle.current?.updateLastCandle(updatedCandle);
                }
            } catch (err) { console.error('Error fetching live price:', err); }
        }, 5000);
        return () => clearInterval(priceTickerInterval);
    }, [isLiveMode]);

    useEffect(() => {
        if (!isLiveMode) return;
        let timeoutId: ReturnType<typeof setTimeout>;
        const scheduleNextAnalysis = () => {
            const currentSettings = settingsRef.current;
            const ltfIntervalSeconds = intervalToSeconds(currentSettings.ltfInterval);
            const now = Date.now();
            const nextCandleCloseTime = (Math.floor(now / (ltfIntervalSeconds * 1000)) + 1) * (ltfIntervalSeconds * 1000);
            let delay = nextCandleCloseTime - now + 3000;
            if (delay < 0) delay += ltfIntervalSeconds * 1000;

            timeoutId = setTimeout(async () => {
                if (!isLiveModeRef.current) return;
                await updateLiveDataRef.current();
                scheduleNextAnalysis();
            }, delay);
        };
        const initialDelay = setTimeout(() => { if (isLiveModeRef.current) { updateLiveDataRef.current().then(scheduleNextAnalysis); } }, 2000);
        return () => { clearTimeout(timeoutId); clearTimeout(initialDelay); };
    }, [isLiveMode]);
    
    const testTelegram = () => sendTelegramNotification("✅ Connection test successful!", settings.telegramToken, settings.telegramChatId);
    const testDiscord = () => sendDiscordNotification(settings.discordWebhookUrl, { content: "✅ Connection test successful!" });

    return (
        <div className="flex flex-col h-screen w-screen font-sans">
            <h1 className="text-lg font-bold p-2 bg-content-light dark:bg-content border-b border-border-color-light dark:border-border-color text-center">
                SMC Multi-Timeframe Strategy Platform
            </h1>
            <Controls
                settings={draftSettings}
                appliedSettings={settings}
                optimizerSettings={draftSettings.optimizerSettings}
                onSettingsChange={handleDraftSettingsChange}
                onOptimizerSettingsChange={handleOptimizerSettingsChange}
                onRun={handleRun}
                onAskFileUpload={onAskFileUpload}
                onBidFileUpload={onBidFileUpload}
                onStartReplay={handleStartReplay}
                onToggleLiveMode={handleToggleLiveMode}
                onRunOptimizer={handleRunOptimizer}
                onTestTelegram={testTelegram}
                onTestDiscord={testDiscord}
                onSendLiveTestSignal={onSendLiveTestSignal}
                onApply={handleApplySettings}
                isLoading={isLoading}
                isReplayActive={isReplayMode}
                isLiveMode={isLiveMode}
                isOptimizing={isOptimizing}
                isCollapsed={isControlsCollapsed}
                onToggleCollapse={handleToggleControlsCollapse}
            />

            {error && <div className="p-2 bg-loss text-white text-center font-bold">{error}</div>}

            <div className="flex-grow flex flex-col min-h-0">
                <div className="flex-grow min-h-0">
                    <ChartContainer
                        ref={chartHandle}
                        settings={settings}
                        candleData={analysisData?.ltf || []}
                        trades={backtestResults?.trades || []}
                        drawings={smcResult?.drawings || []}
                        onReplayStartClick={handleReplayStartClick}
                        isReplayMode={isReplayMode}
                        isWaitingForReplayStart={isWaitingForReplayStart}
                        isPlaying={isPlaying}
                        replaySpeedMultiplier={replaySpeedMultiplier}
                        onPlayPause={handlePlayPause}
                        onNext={handleReplayNext}
                        onExitReplay={handleExitReplay}
                        onSpeedChange={handleSpeedChange}
                        onJumpTo={handleJumpTo}
                        replayIndex={replayIndex}
                        totalReplayCandles={analysisData?.ltf.length || 0}
                    />
                </div>
                <div style={{ height: resultsPanelHeight }}>
                    <ResultsPanel
                        results={isLiveMode ? initialBacktestResults : backtestResults}
                        optimizerResults={optimizerResults}
                        settings={settings}
                        orderStatuses={orderStatuses}
                        onHeightChange={handleResultsPanelHeightChange}
                        onApplySettings={(newSettings) => setDraftSettings(prev => ({...prev, ...newSettings}))}
                        isOptimizing={isOptimizing}
                        isLiveMode={isLiveMode}
                    />
                </div>
            </div>
        </div>
    );
};

export default App;
