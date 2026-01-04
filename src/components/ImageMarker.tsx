import React, { useEffect, useMemo, useRef, useState } from "react";
import { Circle, Image as KonvaImage, Layer, Stage, Text } from "react-konva";
import type Konva from "konva";
import {
  deleteRecord,
  loadRecords,
  saveRecord,
  type InventoryRecord,
  type ManualEntry,
  type PhotoRecord,
  type Point,
} from "../utils/db";

// ✅ Apps Script Web App 배포 URL(/exec)
const WEB_APP_URL =
  "https://script.google.com/macros/s/AKfycbw9-oo--z2rZNutqd8vA7vF_GrOu5m8bsqHyHBD5EbgN3oFXjuxcv9XDkSWmOg0TS2q/exec";

// ✅ Apps Script의 APP_TOKEN과 동일
const APP_TOKEN = "Yhkh08141!@2";

type PhotoItem = {
  id: string;
  imageDataUrl: string;
  image: HTMLImageElement | null;
  points: Point[];
};

function uid() {
  return crypto.randomUUID();
}

/** 안전한 간단 수식 파서: 숫자, + - * / ( ) 만 허용 */
function evalExpr(exprRaw: string): number | null {
  const expr = exprRaw.replace(/\s+/g, "");
  if (!expr) return null;
  if (!/^[0-9+\-*/().]+$/.test(expr)) return null;
  try {
    // eslint-disable-next-line no-new-func
    const v = Function(`"use strict"; return (${expr});`)();
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    return v;
  } catch {
    return null;
  }
}

/** 업로드 이미지 다운스케일: 길이 최대 maxSide */
async function resizeImageToDataURL(
  file: File,
  maxSide = 1600,
  quality = 0.85
): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("image load failed"));
    im.src = URL.createObjectURL(file);
  });

  const { width, height } = img;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas ctx failed");

  ctx.drawImage(img, 0, 0, w, h);

  // objectURL 정리
  try {
    URL.revokeObjectURL(img.src);
  } catch {}

  return canvas.toDataURL("image/jpeg", quality);
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}
function mid(a: { x: number; y: number }, b: { x: number; y: number }) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export default function ImageMarker() {
  const stageRef = useRef<Konva.Stage | null>(null);

  // Stage size
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });

  // View state (pan/zoom)
  const [viewScale, setViewScale] = useState(1);
  const [viewPos, setViewPos] = useState({ x: 0, y: 0 });
  const viewScaleRef = useRef(1);
  const viewPosRef = useRef({ x: 0, y: 0 });
  useEffect(() => void (viewScaleRef.current = viewScale), [viewScale]);
  useEffect(() => void (viewPosRef.current = viewPos), [viewPos]);

  // UI
  const [uiOpen, setUiOpen] = useState(true);

  // Mark settings
  const [color, setColor] = useState<string>("red");
  const [size, setSize] = useState<"S" | "M" | "L">("M");

  const sizeToRadius: Record<"S" | "M" | "L", number> = useMemo(
    () => ({ S: 6, M: 10, L: 14 }),
    []
  );

  // Multi photos
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [photoIdx, setPhotoIdx] = useState(0);

  const currentPhoto = photos[photoIdx] || null;

  // 집계 입력
  const [voucherNo, setVoucherNo] = useState("");
  const [inspector, setInspector] = useState("");
  const [memo, setMemo] = useState("");

  // 수동 계산 모드
  const [manualExpr, setManualExpr] = useState("");
  const [manualEntries, setManualEntries] = useState<ManualEntry[]>([]);

  // 이력
  const [records, setRecords] = useState<InventoryRecord[]>([]);
  const [recordsLoaded, setRecordsLoaded] = useState(false);

  // 선택 삭제
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  // drag/click 구분
  const isDraggingRef = useRef(false);
  const pointerDownRef = useRef(false);
  const movedRef = useRef(false);
  const downPosRef = useRef<{ x: number; y: number } | null>(null);
  const MOVE_THRESHOLD = 4;

  // pinch
  const isPinchingRef = useRef(false);
  const lastPinchDistRef = useRef<number | null>(null);

  // 컨텍스트 메뉴(이력 삭제)
  const [ctxMenu, setCtxMenu] = useState<{
    open: boolean;
    x: number;
    y: number;
    id: string | null;
  }>({ open: false, x: 0, y: 0, id: null });
  const longPressTimerRef = useRef<number | null>(null);

  // ✅ 첫 진입이 무겁지 않게: 레이아웃 먼저, 기록은 나중(패널 열릴 때) 로딩
  useEffect(() => {
    const onResize = () =>
      setStageSize({ w: window.innerWidth, h: window.innerHeight * 0.85 });
    onResize();
    window.addEventListener("resize", onResize);

    const closeMenu = () =>
      setCtxMenu((m) => ({ ...m, open: false, id: null }));
    window.addEventListener("click", closeMenu);
    window.addEventListener("scroll", closeMenu, true);

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
    };
  }, []);

  async function refreshRecords() {
    const list = await loadRecords();
    const sorted = list.sort((a, b) => b.createdAt - a.createdAt).slice(0, 80);
    setRecords(sorted);
    setRecordsLoaded(true);
  }

  // ✅ 패널을 열었을 때만 기록 로딩(초기 렌더 부하 ↓)
  useEffect(() => {
    if (!uiOpen) return;
    if (recordsLoaded) return;

    // idle에 가까운 지연 로딩
    const t = window.setTimeout(() => {
      refreshRecords().catch(() => {});
    }, 50);

    return () => window.clearTimeout(t);
  }, [uiOpen, recordsLoaded]);

  const totalPoints = useMemo(
    () => photos.reduce((sum, p) => sum + p.points.length, 0),
    [photos]
  );
  const totalManual = useMemo(
    () =>
      manualEntries.reduce(
        (sum, m) => sum + (Number.isFinite(m.value) ? m.value : 0),
        0
      ),
    [manualEntries]
  );
  const totalQty = totalPoints + totalManual;

  const countByColor = useMemo(() => {
    const all = photos.flatMap((p) => p.points);
    return all.reduce((acc, p) => {
      acc[p.color] = (acc[p.color] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
  }, [photos]);

  // ✅ 사진 추가(여러 장)
  const handleAddPhotos = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    // input 재선택 가능하게
    e.target.value = "";

    try {
      // 여러 장이면 순차 처리(메모리 폭발 방지)
      for (const file of files) {
        // ✅ 리사이즈해서 저장/렌더 -> 모바일에서 훨씬 가벼움
        const dataUrl = await resizeImageToDataURL(file, 1600, 0.85);
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const im = new Image();
          im.onload = () => resolve(im);
          im.onerror = () => reject(new Error("image decode failed"));
          im.src = dataUrl;
        });

        setPhotos((prev) => [
          ...prev,
          { id: uid(), imageDataUrl: dataUrl, image: img, points: [] },
        ]);
      }

      // 사진이 없던 상태면 0번으로
      setPhotoIdx((idx) => (photos.length === 0 ? 0 : idx));
      // 뷰 리셋(너가 싫어한다면 빼도 됨. 시작 무거움 방지엔 유리)
      setViewScale(1);
      setViewPos({ x: 0, y: 0 });
      setSelectedIndex(null);
    } catch (err: any) {
      alert(`이미지 처리 실패: ${String(err?.message || err)}`);
    }
  };

  // 사진 이동
  const goPrev = () => {
    setPhotoIdx((i) => Math.max(0, i - 1));
    setSelectedIndex(null);
    setViewScale(1);
    setViewPos({ x: 0, y: 0 });
  };
  const goNext = () => {
    setPhotoIdx((i) => Math.min(photos.length - 1, i + 1));
    setSelectedIndex(null);
    setViewScale(1);
    setViewPos({ x: 0, y: 0 });
  };

  // 현재 사진 포인트 추가
  const addPointToCurrent = (x: number, y: number) => {
    if (!currentPhoto) return;
    setPhotos((prev) =>
      prev.map((p, idx) =>
        idx === photoIdx
          ? { ...p, points: [...p.points, { x, y, color, size }] }
          : p
      )
    );
  };

  const removeSelectedFromCurrent = () => {
    if (!currentPhoto) return;
    if (selectedIndex === null) return;

    setPhotos((prev) =>
      prev.map((p, idx) => {
        if (idx !== photoIdx) return p;
        return { ...p, points: p.points.filter((_, i) => i !== selectedIndex) };
      })
    );
    setSelectedIndex(null);
  };

  const undoCurrent = () => {
    if (!currentPhoto) return;
    setPhotos((prev) =>
      prev.map((p, idx) =>
        idx === photoIdx ? { ...p, points: p.points.slice(0, -1) } : p
      )
    );
    setSelectedIndex(null);
  };

  // 클릭/탭으로만 마킹
  const handleStageTapOrClick = () => {
    if (!currentPhoto?.image) return;
    if (isPinchingRef.current || isDraggingRef.current || movedRef.current)
      return;

    const stage = stageRef.current;
    if (!stage) return;

    const pos = stage.getPointerPosition();
    if (!pos) return;

    const transform = stage.getAbsoluteTransform().copy();
    transform.invert();
    const pt = transform.point(pos);

    addPointToCurrent(pt.x, pt.y);
  };

  // PC wheel zoom
  const handleWheel = (e: any) => {
    e.evt.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;

    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    const oldScale = viewScaleRef.current;
    const oldPos = viewPosRef.current;

    const scaleBy = 1.05;
    const direction = e.evt.deltaY > 0 ? -1 : 1;
    let newScale = direction > 0 ? oldScale * scaleBy : oldScale / scaleBy;
    newScale = Math.max(0.3, Math.min(6, newScale));

    const mousePointTo = {
      x: (pointer.x - oldPos.x) / oldScale,
      y: (pointer.y - oldPos.y) / oldScale,
    };

    const newPos = {
      x: pointer.x - mousePointTo.x * newScale,
      y: pointer.y - mousePointTo.y * newScale,
    };

    setViewScale(newScale);
    setViewPos(newPos);
  };

  // drag 판단
  const onPointerDown = () => {
    pointerDownRef.current = true;
    movedRef.current = false;

    const stage = stageRef.current;
    const pos = stage?.getPointerPosition();
    downPosRef.current = pos ? { x: pos.x, y: pos.y } : null;
  };
  const onPointerMove = () => {
    if (!pointerDownRef.current) return;

    const stage = stageRef.current;
    const pos = stage?.getPointerPosition();
    const down = downPosRef.current;
    if (!pos || !down) return;

    const dx = pos.x - down.x;
    const dy = pos.y - down.y;
    if (Math.abs(dx) > MOVE_THRESHOLD || Math.abs(dy) > MOVE_THRESHOLD) {
      movedRef.current = true;
    }
  };
  const onPointerUp = () => {
    pointerDownRef.current = false;
    downPosRef.current = null;
  };

  // pinch zoom
  const handlePinchMove = (e: any) => {
    const evt = e.evt as TouchEvent;
    if (!evt.touches || evt.touches.length !== 2) return;

    if ((evt as any).cancelable) evt.preventDefault();

    const stage = stageRef.current;
    if (!stage) return;

    const rect = stage.container().getBoundingClientRect();
    const t1 = evt.touches[0];
    const t2 = evt.touches[1];

    const p1 = { x: t1.clientX - rect.left, y: t1.clientY - rect.top };
    const p2 = { x: t2.clientX - rect.left, y: t2.clientY - rect.top };

    const currentDist = dist(p1, p2);
    const currentMid = mid(p1, p2);

    isPinchingRef.current = true;
    movedRef.current = true;

    if (lastPinchDistRef.current === null) {
      lastPinchDistRef.current = currentDist;
      return;
    }

    const oldScale = viewScaleRef.current;
    const oldPos = viewPosRef.current;

    const scaleFactor = currentDist / lastPinchDistRef.current;
    let newScale = oldScale * scaleFactor;
    newScale = Math.max(0.3, Math.min(6, newScale));

    const midPointTo = {
      x: (currentMid.x - oldPos.x) / oldScale,
      y: (currentMid.y - oldPos.y) / oldScale,
    };

    const newPos = {
      x: currentMid.x - midPointTo.x * newScale,
      y: currentMid.y - midPointTo.y * newScale,
    };

    setViewScale(newScale);
    setViewPos(newPos);

    lastPinchDistRef.current = currentDist;
  };

  const handleTouchEnd = () => {
    isPinchingRef.current = false;
    lastPinchDistRef.current = null;
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 0);
  };

  // 수동 입력 누적 추가
  const addManual = () => {
    const raw = manualExpr.trim();
    if (!raw) return;

    const v = evalExpr(raw);
    if (v === null) {
      alert("수동 입력은 숫자 또는 25*5 같은 계산식만 가능해");
      return;
    }
    if (v < 0) {
      alert("음수는 안 돼");
      return;
    }

    const entry: ManualEntry = {
      id: uid(),
      expr: raw,
      value: v,
      createdAt: Date.now(),
    };
    setManualEntries((prev) => [...prev, entry]);
    setManualExpr("");
  };

  const deleteManual = (id: string) => {
    setManualEntries((prev) => prev.filter((m) => m.id !== id));
  };

  const clearManual = () => {
    const ok = confirm("수동 입력을 전부 지울까?");
    if (!ok) return;
    setManualEntries([]);
    setManualExpr("");
  };

  // 로컬 저장
  const handleSaveLocal = async () => {
    if (photos.length === 0 && manualEntries.length === 0) {
      alert("사진도 없고 수동 입력도 없는데 뭘 저장하냐…");
      return;
    }

    const record: InventoryRecord = {
      id: uid(),
      createdAt: Date.now(),
      voucherNo: voucherNo.trim() || undefined,
      inspector: inspector.trim() || undefined,
      memo: memo.trim(),
      photos: photos.map<PhotoRecord>((p) => ({
        imageDataUrl: p.imageDataUrl,
        points: p.points,
      })),
      manualEntries,
    };

    await saveRecord(record);
    alert("로컬 저장 완료");
    await refreshRecords();
  };

  // Google Sheets 전송 (form-urlencoded)
  const handleSend = async () => {
    const v = voucherNo.trim();
    const insp = inspector.trim();

    if (!v) return alert("바우처번호 입력");
    if (!insp) return alert("검사자명 입력");
    if (!WEB_APP_URL || WEB_APP_URL.includes("PASTE_YOUR"))
      return alert("WEB_APP_URL 설정 필요");
    if (!APP_TOKEN || APP_TOKEN.includes("CHANGE_ME"))
      return alert("APP_TOKEN 설정 필요");

    const body = new URLSearchParams({
      token: APP_TOKEN,
      voucherNo: v,
      quantity: String(totalQty), // ✅ 총합(포인트+수동)
      inspector: insp,
      memo: memo.trim(), // 선택
      pointsCount: String(totalPoints),
      manualCount: String(totalManual),
      photoCount: String(photos.length),
    });

    try {
      const res = await fetch(WEB_APP_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body,
      });

      const text = await res.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {}

      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
      if (json && json.success === false) throw new Error(json.error);

      alert(`전송 완료 ✅ (총합: ${totalQty})`);
    } catch (err: any) {
      alert(`전송 실패: ${String(err?.message || err)}`);
    }
  };

  // 이력 삭제 (우클릭/롱프레스)
  const openCtxMenuAt = (x: number, y: number, id: string) =>
    setCtxMenu({ open: true, x, y, id });

  const startLongPress = (touch: TouchEvent, recordId: string) => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    const t = touch.touches[0];
    if (!t) return;

    longPressTimerRef.current = window.setTimeout(() => {
      openCtxMenuAt(t.clientX, t.clientY, recordId);
      longPressTimerRef.current = null;
    }, 550);
  };
  const cancelLongPress = () => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleDeleteHistory = async (id: string) => {
    const ok = confirm("이 이력을 삭제할까? (복구 안 됨)");
    if (!ok) return;
    await deleteRecord(id);
    await refreshRecords();
    setCtxMenu({ open: false, x: 0, y: 0, id: null });
  };

  // 이력 불러오기(멀티 사진 복원)
  const loadHistory = async (r: InventoryRecord) => {
    setVoucherNo(r.voucherNo || "");
    setInspector(r.inspector || "");
    setMemo(r.memo || "");
    setManualEntries(r.manualEntries || []);

    // ✅ 사진은 한 번에 너무 무겁게 디코딩하지 않도록 순차 로드
    setPhotos([]);
    setPhotoIdx(0);
    setSelectedIndex(null);
    setViewScale(1);
    setViewPos({ x: 0, y: 0 });

    for (const pr of r.photos || []) {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error("image decode failed"));
        im.src = pr.imageDataUrl;
      });

      setPhotos((prev) => [
        ...prev,
        {
          id: uid(),
          imageDataUrl: pr.imageDataUrl,
          image: img,
          points: pr.points || [],
        },
      ]);
    }
  };

  // 스타일(툴패널 삐져나옴 방지 포함)
  const ui = useMemo(() => {
    const panel: React.CSSProperties = {
      position: "absolute",
      top: 8,
      left: 8,
      zIndex: 999998,
      width: "min(360px, 92vw)",
      maxHeight: "80vh",
      overflow: "auto",
      padding: 12,
      borderRadius: 14,
      border: "1px solid #e5e7eb",
      background: "rgba(255,255,255,0.96)",
      boxShadow: "0 10px 28px rgba(0,0,0,0.10)",
      pointerEvents: "auto",
      boxSizing: "border-box",
      WebkitBackdropFilter: "blur(8px)",
      backdropFilter: "blur(8px)",
    };

    const input: React.CSSProperties = {
      width: "100%",
      maxWidth: "100%",
      boxSizing: "border-box",
      marginTop: 8,
      padding: "10px 12px",
      borderRadius: 12,
      border: "1px solid #d1d5db",
      background: "#fff",
      outline: "none",
      fontSize: 13,
      boxShadow: "inset 0 1px 2px rgba(0,0,0,0.06)",
    };

    const sectionBox: React.CSSProperties = {
      margin: "10px 0",
      padding: 10,
      border: "1px solid #e5e7eb",
      borderRadius: 12,
      background: "linear-gradient(#ffffff, #fafafa)",
      boxShadow: "inset 0 1px 0 rgba(255,255,255,0.7)",
      boxSizing: "border-box",
    };

    const sectionLabel: React.CSSProperties = {
      fontWeight: 900,
      fontSize: 12,
      color: "#374151",
      marginBottom: 6,
    };

    const btnBase: React.CSSProperties = {
      padding: "10px 12px",
      borderRadius: 12,
      border: "1px solid #d1d5db",
      background: "linear-gradient(#ffffff, #f3f4f6)",
      boxShadow: "0 2px 0 rgba(0,0,0,0.06), 0 6px 14px rgba(0,0,0,0.08)",
      fontWeight: 900,
      fontSize: 13,
      cursor: "pointer",
      width: "100%",
      boxSizing: "border-box",
    };

    const btnPrimary: React.CSSProperties = {
      ...btnBase,
      border: "1px solid #111",
      background: "linear-gradient(#1f2937, #111827)",
      color: "#fff",
    };

    const btnAccent: React.CSSProperties = {
      ...btnBase,
      border: "1px solid #2563eb",
      background: "linear-gradient(#3b82f6, #2563eb)",
      color: "#fff",
      boxShadow: "0 2px 0 rgba(0,0,0,0.16), 0 10px 18px rgba(37,99,235,0.25)",
    };

    const smallBtn: React.CSSProperties = {
      padding: "6px 10px",
      borderRadius: 999,
      border: "1px solid #d1d5db",
      background: "linear-gradient(#ffffff, #f3f4f6)",
      boxShadow: "0 2px 0 rgba(0,0,0,0.05), 0 6px 12px rgba(0,0,0,0.08)",
      fontWeight: 900,
      fontSize: 12,
      cursor: "pointer",
    };

    return {
      panel,
      input,
      sectionBox,
      sectionLabel,
      btnPrimary,
      btnAccent,
      smallBtn,
    };
  }, []);

  return (
    <div style={{ padding: 8 }}>
      <div
        style={{
          position: "relative",
          height: "85vh",
          border: "1px solid #ddd",
          borderRadius: 12,
          overflow: "hidden",
          touchAction: "none",
          background: "#fff",
        }}
      >
        {/* 캔버스 */}
        <Stage
          ref={stageRef}
          width={stageSize.w}
          height={stageSize.h}
          x={viewPos.x}
          y={viewPos.y}
          scaleX={viewScale}
          scaleY={viewScale}
          draggable={!isPinchingRef.current}
          onWheel={handleWheel}
          onClick={handleStageTapOrClick}
          onTap={handleStageTapOrClick}
          onMouseDown={onPointerDown}
          onMouseMove={onPointerMove}
          onMouseUp={onPointerUp}
          onTouchStart={onPointerDown}
          onTouchMove={(e) => {
            const evt = e.evt as TouchEvent;
            if (evt.touches && evt.touches.length === 2) handlePinchMove(e);
            else onPointerMove();
          }}
          onTouchEnd={() => {
            onPointerUp();
            handleTouchEnd();
          }}
          onDragStart={() => {
            isDraggingRef.current = true;
          }}
          onDragEnd={() => {
            const stage = stageRef.current;
            if (stage) setViewPos({ x: stage.x(), y: stage.y() });
            setTimeout(() => (isDraggingRef.current = false), 0);
          }}
        >
          <Layer>
            {currentPhoto?.image && <KonvaImage image={currentPhoto.image} />}

            {currentPhoto?.points?.map((p, i) => (
              <React.Fragment key={i}>
                <Circle
                  x={p.x}
                  y={p.y}
                  radius={sizeToRadius[p.size]}
                  fill={p.color}
                  opacity={selectedIndex === i ? 1 : 0.82}
                  stroke={selectedIndex === i ? "#111" : undefined}
                  strokeWidth={selectedIndex === i ? 3 : 0}
                  shadowBlur={selectedIndex === i ? 12 : 0}
                  shadowOpacity={selectedIndex === i ? 0.35 : 0}
                  listening={false}
                />
                <Text
                  x={p.x - 6}
                  y={p.y - 7}
                  text={`${i + 1}`}
                  fontSize={12}
                  fill={p.color === "yellow" ? "#000" : "#fff"}
                  listening={false}
                />
              </React.Fragment>
            ))}
          </Layer>
        </Stage>

        {/* 토글 버튼 */}
        <button
          onClick={() => setUiOpen((v) => !v)}
          style={{
            position: "absolute",
            top: 8,
            right: 8,
            zIndex: 999999,
            pointerEvents: "auto",
            padding: "10px 12px",
            borderRadius: 14,
            border: "1px solid #d1d5db",
            background: "linear-gradient(#ffffff, #f3f4f6)",
            boxShadow: "0 2px 0 rgba(0,0,0,0.06), 0 8px 18px rgba(0,0,0,0.12)",
            fontWeight: 900,
            cursor: "pointer",
          }}
        >
          {uiOpen ? "툴 숨기기" : "툴 보기"}
        </button>

        {/* 툴 패널 */}
        {uiOpen && (
          <div
            style={ui.panel}
            onTouchStart={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                fontWeight: 900,
                fontSize: 14,
                color: "#111",
                marginBottom: 8,
              }}
            >
              컨트롤
            </div>

            {/* 이미지 업로드 + 추가 */}
            <div style={ui.sectionBox}>
              <div style={ui.sectionLabel}>이미지 업로드</div>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={handleAddPhotos}
                style={{
                  width: "100%",
                  maxWidth: "100%",
                  boxSizing: "border-box",
                }}
              />
              <div
                style={{
                  marginTop: 8,
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                }}
              >
                <button
                  onClick={goPrev}
                  disabled={photoIdx <= 0}
                  style={{ ...ui.smallBtn, opacity: photoIdx <= 0 ? 0.5 : 1 }}
                >
                  ◀ 이전
                </button>
                <div
                  style={{ fontWeight: 900, fontSize: 12, color: "#374151" }}
                >
                  사진 {photos.length === 0 ? 0 : photoIdx + 1} /{" "}
                  {photos.length}
                </div>
                <button
                  onClick={goNext}
                  disabled={photoIdx >= photos.length - 1}
                  style={{
                    ...ui.smallBtn,
                    opacity: photoIdx >= photos.length - 1 ? 0.5 : 1,
                  }}
                >
                  다음 ▶
                </button>
              </div>
            </div>

            {/* 집계 입력 */}
            <div style={ui.sectionBox}>
              <div style={ui.sectionLabel}>집계 입력</div>

              <input
                placeholder="바우처번호 (필수)"
                value={voucherNo}
                onChange={(e) => setVoucherNo(e.target.value)}
                style={ui.input}
              />
              <input
                placeholder="검사자 (필수)"
                value={inspector}
                onChange={(e) => setInspector(e.target.value)}
                style={ui.input}
              />

              <div
                style={{
                  ...ui.input,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontWeight: 900,
                }}
                title="총합 = 사진 마킹(포인트) + 수동 입력 누적"
              >
                <span style={{ color: "#374151" }}>총합(자동)</span>
                <span style={{ fontSize: 16 }}>{totalQty}</span>
              </div>

              <input
                placeholder="품번 / 메모 (선택)"
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                style={ui.input}
              />

              <button onClick={handleSend} style={ui.btnAccent}>
                📤 전송 (Google Sheets)
              </button>
            </div>

            {/* ✅ 계산 전송 모드(수동 누적) */}
            <div style={ui.sectionBox}>
              <div style={ui.sectionLabel}>계산 전송 모드 (수동 누적)</div>

              <div style={{ display: "flex", gap: 8 }}>
                <input
                  placeholder="예: 45, 25*5"
                  value={manualExpr}
                  onChange={(e) => setManualExpr(e.target.value)}
                  style={{ ...ui.input, marginTop: 0 }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addManual();
                  }}
                />
                <button
                  onClick={addManual}
                  style={{ ...ui.smallBtn, minWidth: 64 }}
                >
                  추가
                </button>
              </div>

              <div
                style={{
                  marginTop: 8,
                  fontSize: 12,
                  fontWeight: 900,
                  color: "#374151",
                }}
              >
                수동 합계: {totalManual} (총합에 자동 반영됨)
              </div>

              {manualEntries.length > 0 && (
                <>
                  <div
                    style={{
                      marginTop: 8,
                      display: "flex",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    {manualEntries
                      .slice()
                      .reverse()
                      .slice(0, 8)
                      .map((m) => (
                        <span
                          key={m.id}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "6px 10px",
                            borderRadius: 999,
                            border: "1px solid #e5e7eb",
                            background: "#fff",
                            fontSize: 12,
                            fontWeight: 900,
                            color: "#111",
                          }}
                          title={`${m.expr} = ${m.value}`}
                        >
                          {m.expr}={m.value}
                          <button
                            onClick={() => deleteManual(m.id)}
                            style={{
                              border: "none",
                              background: "transparent",
                              cursor: "pointer",
                              fontWeight: 900,
                              color: "#a40000",
                            }}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                  </div>

                  <button
                    onClick={clearManual}
                    style={{
                      ...ui.smallBtn,
                      marginTop: 10,
                      width: "100%",
                      border: "1px solid #ffb3b3",
                      background: "linear-gradient(#fff5f5, #ffecec)",
                      color: "#a40000",
                    }}
                  >
                    수동 입력 전체 삭제
                  </button>
                </>
              )}
            </div>

            {/* 마킹 색상 */}
            <div style={ui.sectionBox}>
              <div style={ui.sectionLabel}>마킹 색상</div>
              <div style={{ display: "flex", gap: 8 }}>
                {(["red", "blue", "yellow", "green"] as const).map((c) => {
                  const active = color === c;
                  return (
                    <button
                      key={c}
                      onClick={() => setColor(c)}
                      style={{
                        flex: 1,
                        padding: "10px 0",
                        borderRadius: 12,
                        border: active
                          ? "2px solid #111"
                          : "1px solid rgba(0,0,0,0.15)",
                        background: c,
                        color: c === "yellow" ? "#111" : "#fff",
                        fontWeight: 900,
                        boxShadow: active
                          ? "0 2px 0 rgba(0,0,0,0.18), 0 10px 18px rgba(0,0,0,0.18)"
                          : "0 2px 0 rgba(0,0,0,0.08), 0 8px 14px rgba(0,0,0,0.10)",
                        cursor: "pointer",
                      }}
                    >
                      {c}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 사이즈 */}
            <div style={ui.sectionBox}>
              <div style={ui.sectionLabel}>사이즈</div>
              <div style={{ display: "flex", gap: 8 }}>
                {(["S", "M", "L"] as const).map((s) => {
                  const active = size === s;
                  return (
                    <button
                      key={s}
                      onClick={() => setSize(s)}
                      style={{
                        flex: 1,
                        padding: "10px 0",
                        borderRadius: 12,
                        border: active ? "2px solid #111" : "1px solid #d1d5db",
                        background: active
                          ? "linear-gradient(#111827, #0b1220)"
                          : "linear-gradient(#ffffff, #f3f4f6)",
                        color: active ? "#fff" : "#111",
                        fontWeight: 900,
                        cursor: "pointer",
                      }}
                    >
                      {s === "S" ? "소" : s === "M" ? "중" : "대"}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 현재 사진 포인트 선택/삭제 */}
            <div style={ui.sectionBox}>
              <div style={ui.sectionLabel}>현재 사진 포인트</div>

              {currentPhoto?.points?.length ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {currentPhoto.points.map((_, i) => (
                    <button
                      key={i}
                      onClick={() => setSelectedIndex(i)}
                      style={{
                        ...ui.smallBtn,
                        border:
                          selectedIndex === i
                            ? "2px solid #111"
                            : "1px solid #d1d5db",
                        background:
                          selectedIndex === i
                            ? "linear-gradient(#111827, #0b1220)"
                            : "linear-gradient(#ffffff, #f3f4f6)",
                        color: selectedIndex === i ? "#fff" : "#111",
                      }}
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
              ) : (
                <div
                  style={{ fontSize: 12, fontWeight: 900, color: "#6b7280" }}
                >
                  현재 사진에 포인트 없음
                </div>
              )}

              <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                <button
                  onClick={undoCurrent}
                  disabled={!currentPhoto || currentPhoto.points.length === 0}
                  style={{
                    ...ui.smallBtn,
                    flex: 1,
                    opacity: !currentPhoto?.points?.length ? 0.5 : 1,
                  }}
                >
                  ↩️ Undo
                </button>
                <button
                  onClick={removeSelectedFromCurrent}
                  disabled={selectedIndex === null}
                  style={{
                    ...ui.smallBtn,
                    flex: 1,
                    border: "1px solid #ffb3b3",
                    background: "linear-gradient(#fff5f5, #ffecec)",
                    color: "#a40000",
                    opacity: selectedIndex === null ? 0.5 : 1,
                  }}
                >
                  🗑️ 선택 삭제
                </button>
              </div>
            </div>

            {/* 전체 카운팅 */}
            <div style={ui.sectionBox}>
              <div style={ui.sectionLabel}>전체 카운팅</div>
              <div style={{ fontSize: 13, fontWeight: 900, color: "#111" }}>
                사진 마킹: {totalPoints} · 수동: {totalManual} · 총합:{" "}
                {totalQty}
              </div>
              <div
                style={{
                  marginTop: 6,
                  fontSize: 12,
                  fontWeight: 900,
                  color: "#374151",
                }}
              >
                🔴 {countByColor.red || 0} / 🔵 {countByColor.blue || 0} / 🟡{" "}
                {countByColor.yellow || 0} / 🟢 {countByColor.green || 0}
              </div>
            </div>

            {/* 로컬 저장 */}
            <div style={ui.sectionBox}>
              <div style={ui.sectionLabel}>로컬 이력 저장</div>
              <button onClick={handleSaveLocal} style={ui.btnPrimary}>
                💾 로컬 저장(이력)
              </button>
            </div>

            {/* 이력 */}
            <div style={{ marginTop: 12 }}>
              <div style={{ fontWeight: 900, marginBottom: 8, color: "#111" }}>
                📜 이력
              </div>

              {!recordsLoaded && (
                <div
                  style={{ color: "#6b7280", fontSize: 12, fontWeight: 900 }}
                >
                  이력 로딩 중…
                </div>
              )}

              {recordsLoaded && records.length === 0 && (
                <div
                  style={{ color: "#6b7280", fontSize: 12, fontWeight: 900 }}
                >
                  저장된 이력 없음
                </div>
              )}

              {records.map((r) => {
                const title = r.voucherNo?.trim()
                  ? `바우처: ${r.voucherNo}`
                  : r.memo?.trim()
                  ? r.memo
                  : "바우처 없음";

                const sub = [
                  r.inspector ? `검사자: ${r.inspector}` : null,
                  `사진 ${r.photos?.length || 0}장`,
                  `포인트 ${
                    r.photos?.reduce(
                      (s, p) => s + (p.points?.length || 0),
                      0
                    ) || 0
                  }`,
                  `수동 ${
                    r.manualEntries?.reduce((s, m) => s + (m.value || 0), 0) ||
                    0
                  }`,
                ]
                  .filter(Boolean)
                  .join(" · ");

                return (
                  <div
                    key={r.id}
                    style={{
                      padding: 10,
                      borderRadius: 12,
                      border: "1px solid #e5e7eb",
                      background: "linear-gradient(#ffffff, #fafafa)",
                      boxShadow:
                        "0 2px 0 rgba(0,0,0,0.05), 0 10px 18px rgba(0,0,0,0.10)",
                      cursor: "pointer",
                      marginBottom: 8,
                    }}
                    onClick={() => loadHistory(r)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openCtxMenuAt(e.clientX, e.clientY, r.id);
                    }}
                    onTouchStart={(e) => startLongPress(e.nativeEvent, r.id)}
                    onTouchEnd={cancelLongPress}
                    onTouchMove={cancelLongPress}
                    title="PC: 우클릭 / 모바일: 길게 눌러 삭제"
                  >
                    <div
                      style={{
                        fontSize: 12,
                        color: "#6b7280",
                        fontWeight: 900,
                      }}
                    >
                      {new Date(r.createdAt).toLocaleString()}
                    </div>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 900,
                        color: "#111",
                        marginTop: 4,
                      }}
                    >
                      {title}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: "#374151",
                        fontWeight: 900,
                        marginTop: 4,
                      }}
                    >
                      {sub}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 컨텍스트 메뉴 */}
        {ctxMenu.open && ctxMenu.id && (
          <div
            style={{
              position: "fixed",
              top: ctxMenu.y,
              left: ctxMenu.x,
              zIndex: 1000000,
              background: "#fff",
              border: "1px solid #e5e7eb",
              borderRadius: 12,
              boxShadow: "0 14px 40px rgba(0,0,0,0.18)",
              overflow: "hidden",
              minWidth: 180,
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => handleDeleteHistory(ctxMenu.id!)}
              style={{
                width: "100%",
                textAlign: "left",
                padding: "10px 12px",
                border: "none",
                background: "linear-gradient(#fff5f5, #ffecec)",
                color: "#a40000",
                fontWeight: 900,
                cursor: "pointer",
              }}
            >
              🗑️ 이력 삭제
            </button>
            <button
              onClick={() =>
                setCtxMenu((m) => ({ ...m, open: false, id: null }))
              }
              style={{
                width: "100%",
                textAlign: "left",
                padding: "10px 12px",
                border: "none",
                background: "#fff",
                color: "#111",
                fontWeight: 900,
                cursor: "pointer",
              }}
            >
              닫기
            </button>
          </div>
        )}

        {/* Copyright */}
        <div
          style={{
            position: "absolute",
            bottom: 10,
            right: 14,
            fontSize: 11,
            color: "rgba(17,17,17,0.55)",
            pointerEvents: "none",
            userSelect: "none",
            fontWeight: 800,
            background: "rgba(255,255,255,0.7)",
            border: "1px solid rgba(229,231,235,0.9)",
            padding: "6px 10px",
            borderRadius: 999,
            WebkitBackdropFilter: "blur(6px)",
            backdropFilter: "blur(6px)",
          }}
        >
          © 2026 오영환 (Younghwan Oh). All rights reserved.
        </div>
      </div>
    </div>
  );
}
