import * as ScreenOrientation from "expo-screen-orientation";
import { getApps, initializeApp } from "firebase/app";
import {
  query as databaseQuery,
  get,
  getDatabase,
  orderByChild,
  push,
  ref,
  remove,
  serverTimestamp,
  set,
} from "firebase/database";
import { Client, Message } from "paho-mqtt";
import React, { useEffect, useRef, useState } from "react";
import { Alert, AppState, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import MapView, { Polyline as MapPolyline, Marker, Callout, PROVIDER_GOOGLE, Region, AnimatedRegion } from "react-native-maps";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Path, Polyline as SvgPolyline, Line as SvgLine, Circle as SvgCircle, Text as SvgText } from "react-native-svg";
import { LinearGradient } from "expo-linear-gradient";
const carIcon = require("../assets/images/car-icon.png");
// ==========================================================
// THEME - RACING
// ==========================================================
const THEME = {
  bgPage: "#0F172A",
  bgPanel: "#1E293B",
  bgPanelAlt: "#111827",
  accent: "#F97316",
  accentPressed: "#EA580C",
  success: "#22C55E",
  successPressed: "#16A34A",
  danger: "#EF4444",
  dangerPressed: "#DC2626",
  neutral: "#475569",
  border: "#334155",
  textPrimary: "#F8FAFC",
  textSecondary: "#94A3B8",
  textMuted: "#64748B",
};
// ==========================================================
// MQTT
// ==========================================================
const MQTT_HOST = "broker.emqx.io";
const MQTT_PORT = 8084;
const MQTT_PATH = "/mqtt";

const TOPIC_CONTROL = "sastra/fortuner-rc/control";
const TOPIC_STATUS = "sastra/fortuner-rc/status";
const TOPIC_TELEMETRY = "sastra/fortuner-rc/telemetry";

const HISTORY_SAMPLE_INTERVAL = 30000;
const HISTORY_LIMIT = 30;
const PLAYBACK_STEP_DURATION = 1000; // ms per titik, makin kecil makin cepat
const CAMERA_UPDATE_EVERY = 3; // kamera update tiap berapa titik
const CAMERA_FOLLOW_DURATION = 1600; // durasi geser kamera, dibuat lebih lambat/halus
// ==========================================================
// FIREBASE
// Isi dari Firebase Console > Project settings > Web app.
// ==========================================================
const firebaseConfig = {
  apiKey: "AIzaSyAiSJcwiND43ASxI9j0zKsvX0Ud4h8VT-w",
  authDomain: "job5-b0222.firebaseapp.com",
  databaseURL: "https://job5-b0222-default-rtdb.firebaseio.com",
  projectId: "job5-b0222",
  storageBucket: "job5-b0222.firebasestorage.app",
  messagingSenderId: "788022829193",
  appId: "1:788022829193:web:4f6411158ebc9b93c22658",
  measurementId: "G-RH98X0VFHC",
};

const firebaseApp =
  getApps().length === 0
    ? initializeApp(firebaseConfig)
    : getApps()[0];

const database = getDatabase(firebaseApp);
const FIREBASE_DEVICE_ID = "fortuner-rc-01";
const TELEMETRY_PATH = `rc_devices/${FIREBASE_DEVICE_ID}/telemetry`;
const LATEST_PATH = `rc_devices/${FIREBASE_DEVICE_ID}/latest`;

// ==========================================================
// DEFAULT MAP CENTER - POLITEKNIK NEGERI BALI
// Dipakai sementara jika GPS belum mendapat fix.
// ==========================================================
const DEFAULT_LOCATION = {
  latitude: -8.7991974,
  longitude: 115.1618184,
};

const DEFAULT_REGION: Region = {
  ...DEFAULT_LOCATION,
  latitudeDelta: 0.004,
  longitudeDelta: 0.004,
};

// ==========================================================
// TYPE
// ==========================================================
type ControlButtonProps = {
  label: string;
  onPress?: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  danger?: boolean;
  small?: boolean;
  fill?: boolean;
  fillVertical?: boolean;
};

type TelemetryData = {
  temperature: number | null;
  humidity: number | null;
  gpsValid: boolean;
  satellites: number;
  latitude: number;
  longitude: number;
  locationSource: string;
  lineFollowerOn: boolean;
  cameraState: string;
  carState: string;
};

type LocationHistoryPoint = {
  label: string;
  latitude: number;
  longitude: number;
  temperature: number | null;
  humidity: number | null;
  capturedAtMs: number;
  dateKey: string;
};

type FirebaseTelemetryRecord = {
  localTime: string;
  capturedAtMs: number;
  dateKey: string;
  temperature: number | null;
  humidity: number | null;
  latitude: number;
  longitude: number;
};


export default function App() {
  const clientRef = useRef<Client | null>(null);
  const mapRef = useRef<MapView | null>(null);
  const historyMapRef = useRef<MapView | null>(null);
  const mapRegionRef = useRef<Region>(DEFAULT_REGION);
  const lastHistorySampleRef = useRef(0);

  // S = stop, F = maju, B = mundur
  const driveRef = useRef<"S" | "F" | "B">("S");

  // C = center, L = kiri, R = kanan
  const steerRef = useRef<"C" | "L" | "R">("C");

  const [connected, setConnected] = useState(false);
  const [lastStatus, setLastStatus] = useState("-");
  const [lineFollowerOn, setLineFollowerOn] = useState(false);

  const [temperature, setTemperature] = useState<number | null>(null);
  const [humidity, setHumidity] = useState<number | null>(null);
  const [latitude, setLatitude] = useState(DEFAULT_LOCATION.latitude);
  const [longitude, setLongitude] = useState(DEFAULT_LOCATION.longitude);
  const [gpsValid, setGpsValid] = useState(false);
  const [satellites, setSatellites] = useState(0);
  const [locationSource, setLocationSource] = useState("DEFAULT_PNB");
  const [cameraState, setCameraState] = useState("NORMAL");
  const [carState, setCarState] = useState("STANDBY");
  const [lastTelemetry, setLastTelemetry] = useState("-");
  const [firebaseSaveStatus, setFirebaseSaveStatus] =
    useState("Firebase: -");
  const [currentScreen, setCurrentScreen] =
    useState<"main" | "history" | "datePicker" | "playback" | "analysis">("main");

  const [datePickerTarget, setDatePickerTarget] =
    useState<"history" | "playback" | "analysis">("history");

  const [playbackIndex, setPlaybackIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const playbackMapRef = useRef<MapView | null>(null);
  const cameraStepCounterRef = useRef(0);

  const markerPosition = useRef(
    new AnimatedRegion({
      latitude: DEFAULT_LOCATION.latitude,
      longitude: DEFAULT_LOCATION.longitude,
      latitudeDelta: 0,
      longitudeDelta: 0,
    })
  ).current;
  const [firebaseHistory, setFirebaseHistory] =
    useState<LocationHistoryPoint[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedHistoryDate, setSelectedHistoryDate] =
    useState<string>("ALL");
  const [locationHistory, setLocationHistory] =
    useState<LocationHistoryPoint[]>([]);

  const markerCoordinate = {
    latitude,
    longitude,
  };

  // ========================================================
  // LANDSCAPE KIRI
  // ========================================================
  useEffect(() => {
    const lockOrientation = async () => {
      try {
        await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
      } catch (error) {
        console.log("Gagal mengunci orientasi:", error);
      }
    };

    lockOrientation();

    // Re-lock jika orientasi kedeteksi berubah (misal habis Alert/modal)
    const orientationSub = ScreenOrientation.addOrientationChangeListener(
      (event) => {
        const o = event.orientationInfo.orientation;
        const isPortrait =
          o === ScreenOrientation.Orientation.PORTRAIT_UP ||
          o === ScreenOrientation.Orientation.PORTRAIT_DOWN;
        if (isPortrait) {
          lockOrientation();
        }
      }
    );

    // Re-lock setiap app balik ke foreground (habis Alert, dev menu, dll)
    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        lockOrientation();
      }
    });

    return () => {
      ScreenOrientation.removeOrientationChangeListener(orientationSub);
      appStateSub.remove();
      void ScreenOrientation.unlockAsync();
    };
  }, []);

  // ========================================================
  // MQTT CONNECTION
  // ========================================================
  useEffect(() => {
    const clientId =
      "expo_rc_map_" + Math.random().toString(16).slice(2, 10);

    const client = new Client(
      MQTT_HOST,
      MQTT_PORT,
      MQTT_PATH,
      clientId
    );

    clientRef.current = client;

    client.onConnectionLost = (responseObject: any) => {
      setConnected(false);
      console.log(
        "MQTT connection lost:",
        responseObject?.errorMessage
      );
    };

    client.onMessageArrived = (message: Message) => {
      const topic = message.destinationName;
      const payload = message.payloadString;

      if (topic === TOPIC_TELEMETRY) {
        handleTelemetry(payload);
        return;
      }

      if (topic !== TOPIC_STATUS) return;

      const status = payload.trim();
      setLastStatus(status);

      if (status === "LF_ON") {
        setLineFollowerOn(true);
      } else if (status === "LF_OFF") {
        setLineFollowerOn(false);
      }
    };

    client.connect({
      useSSL: true,
      timeout: 8,
      reconnect: true,

      onSuccess: () => {
        setConnected(true);
        console.log("MQTT connected");
        client.subscribe(TOPIC_STATUS);
        client.subscribe(TOPIC_TELEMETRY);
      },

      onFailure: (error: any) => {
        setConnected(false);
        console.log(
          "MQTT connection failed:",
          error?.errorMessage
        );
      },
    });

    return () => {
      if (client.isConnected()) {
        client.disconnect();
      }
    };
  }, []);

  // ========================================================
  // FORMAT TANGGAL HISTORY
  // dateKey dipakai untuk filter dan hapus history per hari.
  // Format: YYYY-MM-DD
  // ========================================================
  const pad2 = (value: number) => String(value).padStart(2, "0");

  const getDateKeyFromMs = (ms: number) => {
    const date = new Date(ms);
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
      date.getDate()
    )}`;
  };

  const formatDateLabel = (dateKey: string) => {
    if (dateKey === "ALL") return "Semua";

    const [year, month, day] = dateKey.split("-");
    if (!year || !month || !day) return dateKey;

    return `${day}/${month}/${year}`;
  };

  // ========================================================
  // SIMPAN TELEMETRY KE FIREBASE REALTIME DATABASE
  // Data disimpan hanya saat GPS valid, setiap 30 detik.
  // Path:
  // rc_devices/fortuner-rc-01/latest
  // rc_devices/fortuner-rc-01/telemetry/{auto_id}
  // ========================================================
  const saveTelemetryToFirebase = async (
    record: FirebaseTelemetryRecord
  ) => {
    try {
      const dataToSave = {
        timestamp: serverTimestamp(),
        localTime: record.localTime,
        capturedAtMs: record.capturedAtMs,
        dateKey: record.dateKey,
        latitude: record.latitude,
        longitude: record.longitude,
        temperature: record.temperature,
        humidity: record.humidity,
      };

      await set(ref(database, LATEST_PATH), dataToSave);
      await push(ref(database, TELEMETRY_PATH), dataToSave);

      setFirebaseSaveStatus(`Firebase: tersimpan ${record.localTime}`);
      console.log("Realtime Database saved:", dataToSave);
    } catch (error) {
      console.log("Gagal menyimpan Realtime Database:", error);
      setFirebaseSaveStatus("Firebase: gagal simpan");
    }
  };

  const loadFirebaseHistory = async () => {
    try {
      setHistoryLoading(true);

      const snapshot = await get(
        databaseQuery(
          ref(database, TELEMETRY_PATH),
          orderByChild("capturedAtMs")
        )
      );

      const points: LocationHistoryPoint[] = [];

      if (snapshot.exists()) {
        snapshot.forEach((childSnapshot) => {
          const data = childSnapshot.val();

          if (
            !data ||
            typeof data.latitude !== "number" ||
            typeof data.longitude !== "number"
          ) {
            return;
          }

          const capturedAtMs =
            typeof data.capturedAtMs === "number"
              ? data.capturedAtMs
              : 0;

          points.push({
            label:
              typeof data.localTime === "string"
                ? data.localTime
                : "-",
            capturedAtMs,
            dateKey:
              typeof data.dateKey === "string"
                ? data.dateKey
                : getDateKeyFromMs(capturedAtMs),
            latitude: data.latitude,
            longitude: data.longitude,
            temperature:
              typeof data.temperature === "number"
                ? data.temperature
                : null,
            humidity:
              typeof data.humidity === "number"
                ? data.humidity
                : null,
          });
        });
      }

      points.sort((a, b) => a.capturedAtMs - b.capturedAtMs);
      setFirebaseHistory(points);

      const availableDates = new Set(points.map((point) => point.dateKey));
      if (
        selectedHistoryDate !== "ALL" &&
        !availableDates.has(selectedHistoryDate)
      ) {
        setSelectedHistoryDate("ALL");
      }
    } catch (error) {
      console.log("Gagal membaca history Realtime Database:", error);
      Alert.alert(
        "Gagal membaca history",
        "Periksa koneksi internet dan rules Realtime Database."
      );
    } finally {
      setHistoryLoading(false);
    }
  };

  const openHistoryScreen = () => {
    setCurrentScreen("history");
    void loadFirebaseHistory();
  };

  const confirmDeleteSelectedDate = () => {
    if (selectedHistoryDate === "ALL") {
      Alert.alert(
        "Pilih tanggal dulu",
        "Silakan pilih tanggal history yang ingin dihapus. Tombol ini tidak menghapus semua data saat filter masih SEMUA."
      );
      return;
    }

    Alert.alert(
      "Hapus history tanggal ini?",
      `Semua titik perjalanan tanggal ${formatDateLabel(
        selectedHistoryDate
      )} akan dihapus dari Realtime Database.`,
      [
        {
          text: "Batal",
          style: "cancel",
        },
        {
          text: "Hapus",
          style: "destructive",
          onPress: () => deleteFirebaseHistoryByDate(selectedHistoryDate),
        },
      ]
    );
  };

  const deleteFirebaseHistoryByDate = async (targetDateKey: string) => {
    try {
      setHistoryLoading(true);

      const snapshot = await get(ref(database, TELEMETRY_PATH));
      const deletePromises: Promise<void>[] = [];

      if (snapshot.exists()) {
        snapshot.forEach((childSnapshot) => {
          const data = childSnapshot.val();
          const childKey = childSnapshot.key;

          if (!childKey || !data) return;

          const capturedAtMs =
            typeof data.capturedAtMs === "number"
              ? data.capturedAtMs
              : 0;

          const pointDateKey =
            typeof data.dateKey === "string"
              ? data.dateKey
              : getDateKeyFromMs(capturedAtMs);

          if (pointDateKey === targetDateKey) {
            deletePromises.push(
              remove(ref(database, `${TELEMETRY_PATH}/${childKey}`))
            );
          }
        });
      }

      await Promise.all(deletePromises);

      setLocationHistory((previousHistory) =>
        previousHistory.filter(
          (point) => point.dateKey !== targetDateKey
        )
      );

      setFirebaseSaveStatus(
        `Firebase: history ${formatDateLabel(targetDateKey)} dihapus`
      );
      setSelectedHistoryDate("ALL");
      await loadFirebaseHistory();
    } catch (error) {
      console.log("Gagal menghapus history tanggal tertentu:", error);
      Alert.alert(
        "Gagal menghapus history",
        "Periksa koneksi internet dan rules Realtime Database."
      );
    } finally {
      setHistoryLoading(false);
    }
  };

  // ========================================================
  // HANDLE TELEMETRY
  // ========================================================
  const handleTelemetry = (payload: string) => {
    try {
      const data: TelemetryData = JSON.parse(payload);

      const nextLatitude =
        typeof data.latitude === "number"
          ? data.latitude
          : DEFAULT_LOCATION.latitude;

      const nextLongitude =
        typeof data.longitude === "number"
          ? data.longitude
          : DEFAULT_LOCATION.longitude;

      const nextGpsValid = data.gpsValid === true;

      const nextTemperature =
        typeof data.temperature === "number"
          ? data.temperature
          : null;

      const nextHumidity =
        typeof data.humidity === "number"
          ? data.humidity
          : null;

      const now = new Date();
      const nowMs = now.getTime();
      const timeLabel = now.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });

      setTemperature(nextTemperature);
      setHumidity(nextHumidity);
      setLatitude(nextLatitude);
      setLongitude(nextLongitude);
      setGpsValid(nextGpsValid);
      setSatellites(
        typeof data.satellites === "number"
          ? data.satellites
          : 0
      );
      setLocationSource(
        typeof data.locationSource === "string"
          ? data.locationSource
          : "DEFAULT_PNB"
      );
      setLineFollowerOn(data.lineFollowerOn === true);
      setCameraState(
        typeof data.cameraState === "string"
          ? data.cameraState
          : "NORMAL"
      );
      setCarState(
        typeof data.carState === "string"
          ? data.carState
          : "STANDBY"
      );
      setLastTelemetry(timeLabel);

      if (
        nowMs - lastHistorySampleRef.current >=
        HISTORY_SAMPLE_INTERVAL &&
        nextGpsValid
      ) {
        lastHistorySampleRef.current = nowMs;

        const telemetryRecord: FirebaseTelemetryRecord = {
          localTime: timeLabel,
          capturedAtMs: nowMs,
          dateKey: getDateKeyFromMs(nowMs),
          temperature: nextTemperature,
          humidity: nextHumidity,
          latitude: nextLatitude,
          longitude: nextLongitude,
        };

        void saveTelemetryToFirebase(telemetryRecord);

        setLocationHistory((previousHistory) => {
          const nextHistory = [
            ...previousHistory,
            {
              label: timeLabel,
              capturedAtMs: nowMs,
              dateKey: getDateKeyFromMs(nowMs),
              latitude: nextLatitude,
              longitude: nextLongitude,
              temperature: nextTemperature,
              humidity: nextHumidity,
            },
          ];

          return nextHistory.slice(-HISTORY_LIMIT);
        });
      }

      // Jangan auto-geser maps ke GPS terbaru.
      // Marker tetap update, tetapi user tetap bebas melihat track lama.
    } catch (error) {
      console.log("Telemetry JSON tidak valid:", error);
    }
  };

  // ========================================================
  // MAP REGION
  // ========================================================
  const handleRegionChangeComplete = (region: Region) => {
    mapRegionRef.current = region;
  };

  // ========================================================
  // KIRIM MQTT
  // ========================================================
  const sendCommand = (command: string): boolean => {
    const client = clientRef.current;

    if (!client || !connected || !client.isConnected()) {
      Alert.alert(
        "MQTT belum terhubung",
        "Periksa koneksi internet dan broker MQTT."
      );
      return false;
    }

    const message = new Message(command);
    message.destinationName = TOPIC_CONTROL;
    message.qos = 0;
    message.retained = false;

    client.send(message);
    console.log("SEND:", command);

    return true;
  };

  // ========================================================
  // MANUAL COMMAND
  // Jika LF aktif, matikan LF sebelum kontrol manual.
  // ========================================================
  const sendManualCommand = (command: string) => {
    if (lineFollowerOn) {
      sendCommand("LF_OFF");
      setLineFollowerOn(false);
    }

    sendCommand(command);
  };

  // ========================================================
  // KOMBINASI DRIVE + STEERING
  // ========================================================
  const publishCombinedCommand = () => {
    const drive = driveRef.current;
    const steer = steerRef.current;

    let command = "S";

    if (drive === "F" && steer === "L") {
      command = "G";
    } else if (drive === "F" && steer === "R") {
      command = "I";
    } else if (drive === "B" && steer === "L") {
      command = "H";
    } else if (drive === "B" && steer === "R") {
      command = "J";
    } else if (drive === "F") {
      command = "F";
    } else if (drive === "B") {
      command = "B";
    } else if (steer === "L") {
      command = "L";
    } else if (steer === "R") {
      command = "R";
    }

    sendManualCommand(command);
  };

  const setDrive = (value: "S" | "F" | "B") => {
    driveRef.current = value;
    publishCombinedCommand();
  };

  const setSteering = (value: "C" | "L" | "R") => {
    steerRef.current = value;
    publishCombinedCommand();
  };

  // ========================================================
  // STOP
  // ========================================================
  const stopRobot = () => {
    driveRef.current = "S";
    steerRef.current = "C";

    if (lineFollowerOn) {
      sendCommand("LF_OFF");
      setLineFollowerOn(false);
    }

    sendCommand("S");
  };

  // ========================================================
  // TOGGLE LINE FOLLOWER
  // ========================================================
  const toggleLineFollower = () => {
    driveRef.current = "S";
    steerRef.current = "C";

    if (lineFollowerOn) {
      if (sendCommand("LF_OFF")) {
        setLineFollowerOn(false);
      }
    } else {
      if (sendCommand("LF_ON")) {
        setLineFollowerOn(true);
      }
    }
  };

  // ========================================================
  // RESET WIFI
  // ========================================================
  const confirmResetWiFi = () => {
    Alert.alert(
      "Reset WiFi ESP32?",
      "ESP32 akan menghapus WiFi tersimpan dan membuka portal WiFiManager.",
      [
        {
          text: "Batal",
          style: "cancel",
        },
        {
          text: "Reset",
          style: "destructive",
          onPress: () => sendCommand("RESET_WIFI"),
        },
      ]
    );
  };

  // ========================================================
  // MAP ZOOM
  // ========================================================
  const zoomMap = (direction: "in" | "out") => {
    const factor = direction === "in" ? 0.55 : 1.8;
    const currentRegion = mapRegionRef.current;
    const nextRegion = {
      ...currentRegion,
      latitudeDelta: Math.max(
        0.0008,
        Math.min(0.08, currentRegion.latitudeDelta * factor)
      ),
      longitudeDelta: Math.max(
        0.0008,
        Math.min(0.08, currentRegion.longitudeDelta * factor)
      ),
    };

    mapRegionRef.current = nextRegion;
    mapRef.current?.animateToRegion(nextRegion, 300);
  };

  const focusRobot = () => {
    const nextRegion = {
      ...mapRegionRef.current,
      latitude,
      longitude,
    };

    mapRegionRef.current = nextRegion;
    mapRef.current?.animateToRegion(nextRegion, 300);
  };

  const openDatePickerScreen = () => {
    if (historyDateKeys.length === 0) {
      Alert.alert(
        "Belum ada tanggal",
        "Belum ada history GPS yang tersimpan di Realtime Database."
      );
      return;
    }
    setDatePickerTarget("history");
    setCurrentScreen("datePicker");
  };

  const selectHistoryDateSafely = (dateKey: string) => {
    setSelectedHistoryDate(dateKey);

    setTimeout(() => {
      if (datePickerTarget === "playback") {
        openPlaybackScreen(dateKey);
      } else if (datePickerTarget === "analysis") {
        setCurrentScreen("analysis");
      } else {
        setCurrentScreen("history");
      }
    }, 120);
  };

  const openPlaybackScreen = (dateKeyOverride?: string) => {
    const targetDateKey = dateKeyOverride ?? selectedHistoryDate;
    const source =
      targetDateKey === "ALL"
        ? firebaseHistory
        : firebaseHistory.filter((point) => point.dateKey === targetDateKey);

    if (source.length === 0) {
      Alert.alert(
        "Kosong",
        "Tidak ada rute history untuk dianimasikan pada tanggal ini."
      );
      setCurrentScreen("datePicker");
      return;
    }

    setPlaybackIndex(0);
    setIsPlaying(false);
    setPlaybackIndex(0);
    setIsPlaying(false);
    cameraStepCounterRef.current = 0;
    setMarkerRotation(0);
    const firstPoint = source[0];
    markerPosition.setValue({
      latitude: firstPoint.latitude,
      longitude: firstPoint.longitude,
      latitudeDelta: 0,
      longitudeDelta: 0,
    });

    setCurrentScreen("playback");
  };

  const restartPlayback = () => {
    if (filteredFirebaseHistory.length === 0) return;

    setIsPlaying(false);
    setPlaybackIndex(0);
    cameraStepCounterRef.current = 0;
    setMarkerRotation(0);

    const firstPoint = filteredFirebaseHistory[0];
    markerPosition.setValue({
      latitude: firstPoint.latitude,
      longitude: firstPoint.longitude,
      latitudeDelta: 0,
      longitudeDelta: 0,
    });

    playbackMapRef.current?.animateToRegion(
      {
        latitude: firstPoint.latitude,
        longitude: firstPoint.longitude,
        latitudeDelta: 0.006,
        longitudeDelta: 0.006,
      },
      400
    );
  };

  const formatSensor = (value: number | null, unit: string) => {
    if (value === null) return "-";
    return `${value.toFixed(1)} ${unit}`;
  };
  const haversineDistanceMeters = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

type TripStats = {
  totalDistanceKm: number;
  durationMinutes: number;
  avgSpeedKmh: number;
  maxSpeedKmh: number;
  avgTemp: number | null;
  minTemp: number | null;
  maxTemp: number | null;
  avgHumidity: number | null;
  minHumidity: number | null;
  maxHumidity: number | null;
};

const computeTripStats = (points: LocationHistoryPoint[]): TripStats => {
  if (points.length < 2) {
    return {
      totalDistanceKm: 0,
      durationMinutes: 0,
      avgSpeedKmh: 0,
      maxSpeedKmh: 0,
      avgTemp: null,
      minTemp: null,
      maxTemp: null,
      avgHumidity: null,
      minHumidity: null,
      maxHumidity: null,
    };
  }

  let totalDistanceMeters = 0;
  let maxSpeedKmh = 0;

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const distanceMeters = haversineDistanceMeters(
      prev.latitude,
      prev.longitude,
      curr.latitude,
      curr.longitude
    );
    totalDistanceMeters += distanceMeters;

    const deltaSeconds = (curr.capturedAtMs - prev.capturedAtMs) / 1000;
    if (deltaSeconds > 0) {
      const speedKmh = (distanceMeters / deltaSeconds) * 3.6;
      if (speedKmh > maxSpeedKmh) maxSpeedKmh = speedKmh;
    }
  }

  const durationMinutes =
    (points[points.length - 1].capturedAtMs - points[0].capturedAtMs) / 60000;

  const totalDistanceKm = totalDistanceMeters / 1000;
  const avgSpeedKmh =
    durationMinutes > 0 ? totalDistanceKm / (durationMinutes / 60) : 0;

  const temps = points
    .map((p) => p.temperature)
    .filter((v): v is number => v !== null);
  const humidities = points
    .map((p) => p.humidity)
    .filter((v): v is number => v !== null);

  return {
    totalDistanceKm,
    durationMinutes,
    avgSpeedKmh,
    maxSpeedKmh,
    avgTemp: temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null,
    minTemp: temps.length ? Math.min(...temps) : null,
    maxTemp: temps.length ? Math.max(...temps) : null,
    avgHumidity: humidities.length
      ? humidities.reduce((a, b) => a + b, 0) / humidities.length
      : null,
    minHumidity: humidities.length ? Math.min(...humidities) : null,
    maxHumidity: humidities.length ? Math.max(...humidities) : null,
  };
};

const hexToRgb = (hex: string) => {
  const bigint = parseInt(hex.replace("#", ""), 16);
  return { r: (bigint >> 16) & 255, g: (bigint >> 8) & 255, b: bigint & 255 };
};

const componentToHex = (value: number) => {
  const clamped = Math.max(0, Math.min(255, Math.round(value)));
  return clamped.toString(16).padStart(2, "0");
};

const interpolateColor = (hex1: string, hex2: string, ratio: number): string => {
  const c1 = hexToRgb(hex1);
  const c2 = hexToRgb(hex2);
  const r = c1.r + (c2.r - c1.r) * ratio;
  const g = c1.g + (c2.g - c1.g) * ratio;
  const b = c1.b + (c2.b - c1.b) * ratio;
  return `#${componentToHex(r)}${componentToHex(g)}${componentToHex(b)}`;
};

const getHeatColor = (value: number | null, min: number, max: number): string => {
  if (value === null) return THEME.neutral;
  let t = max === min ? 0.5 : (value - min) / (max - min);
  t = Math.pow(t, 0.5); // perkuat kontras untuk rentang sempit
  if (t < 0.5) {
    return interpolateColor("#2563EB", "#FACC15", t / 0.5);
  }
  return interpolateColor("#FACC15", "#EF4444", (t - 0.5) / 0.5);
};
  const calculateBearing = (
    startLat: number,
    startLng: number,
    endLat: number,
    endLng: number
  ): number => {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const toDeg = (rad: number) => (rad * 180) / Math.PI;

    const dLng = toRad(endLng - startLng);
    const lat1 = toRad(startLat);
    const lat2 = toRad(endLat);

    const y = Math.sin(dLng) * Math.cos(lat2);
    const x =
      Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);

    const bearing = toDeg(Math.atan2(y, x));
    return (bearing + 360) % 360;
  };
  const [markerRotation, setMarkerRotation] = useState(0);

  const historyDateKeys = Array.from(
    new Set(firebaseHistory.map((point) => point.dateKey))
  ).sort((a, b) => b.localeCompare(a));
const getBoundingRegion = (points: LocationHistoryPoint[]): Region => {
  if (points.length === 0) return DEFAULT_REGION;

  let minLat = points[0].latitude;
  let maxLat = points[0].latitude;
  let minLng = points[0].longitude;
  let maxLng = points[0].longitude;

  points.forEach((p) => {
    minLat = Math.min(minLat, p.latitude);
    maxLat = Math.max(maxLat, p.latitude);
    minLng = Math.min(minLng, p.longitude);
    maxLng = Math.max(maxLng, p.longitude);
  });
const filterGpsOutliers = (points: LocationHistoryPoint[]): LocationHistoryPoint[] => {
  if (points.length < 3) return points;

  const sortedLat = [...points].sort((a, b) => a.latitude - b.latitude);
  const sortedLng = [...points].sort((a, b) => a.longitude - b.longitude);
  const medianLat = sortedLat[Math.floor(sortedLat.length / 2)].latitude;
  const medianLng = sortedLng[Math.floor(sortedLng.length / 2)].longitude;

  const MAX_DISTANCE_METERS = 2000; // sesuaikan: RC dianggap tidak mungkin lebih dari 2km dari titik median

  return points.filter((p) => {
    const distance = haversineDistanceMeters(p.latitude, p.longitude, medianLat, medianLng);
    return distance <= MAX_DISTANCE_METERS;
  });
};
  const latitude = (minLat + maxLat) / 2;
  const longitude = (minLng + maxLng) / 2;
  const latitudeDelta = Math.max((maxLat - minLat) * 1.5, 0.004);
  const longitudeDelta = Math.max((maxLng - minLng) * 1.5, 0.004);

  return { latitude, longitude, latitudeDelta, longitudeDelta };
};
  const filteredFirebaseHistory =
    selectedHistoryDate === "ALL"
      ? firebaseHistory
      : firebaseHistory.filter(
        (point) => point.dateKey === selectedHistoryDate
      );

  const selectedDateLabel =
    selectedHistoryDate === "ALL"
      ? "Semua tanggal"
      : formatDateLabel(selectedHistoryDate);

  const MAX_HISTORY_MARKERS = 120;
  const historyMarkerStep = Math.max(
    1,
    Math.ceil(filteredFirebaseHistory.length / MAX_HISTORY_MARKERS)
  );

  const displayedHistoryMarkers = filteredFirebaseHistory.filter(
    (_, index) =>
      index === 0 ||
      index === filteredFirebaseHistory.length - 1 ||
      index % historyMarkerStep === 0
  );

  const historyMapRegion: Region =
    filteredFirebaseHistory.length > 0
      ? {
        latitude:
          filteredFirebaseHistory[
            filteredFirebaseHistory.length - 1
          ].latitude,
        longitude:
          filteredFirebaseHistory[
            filteredFirebaseHistory.length - 1
          ].longitude,
        latitudeDelta: 0.35,
        longitudeDelta: 0.35,
      }
      : DEFAULT_REGION;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;

    if (currentScreen === "playback" && isPlaying && filteredFirebaseHistory.length > 0) {
      if (playbackIndex < filteredFirebaseHistory.length - 1) {
        const nextIndex = playbackIndex + 1;
        const nextPoint = filteredFirebaseHistory[nextIndex];
        const isLastPoint = nextIndex === filteredFirebaseHistory.length - 1;
        const currentPointForBearing = filteredFirebaseHistory[playbackIndex];
        if (currentPointForBearing) {
          const bearing = calculateBearing(
            currentPointForBearing.latitude,
            currentPointForBearing.longitude,
            nextPoint.latitude,
            nextPoint.longitude
          );
          setMarkerRotation(bearing);
        }
        // Marker tetap gerak cepat setiap titik
        markerPosition.timing({
          latitude: nextPoint.latitude,
          longitude: nextPoint.longitude,
          latitudeDelta: 0,
          longitudeDelta: 0,
          duration: PLAYBACK_STEP_DURATION,
          useNativeDriver: false,
          toValue: 0
        }).start();

        // Kamera cuma update tiap CAMERA_UPDATE_EVERY titik, dengan durasi lebih lambat/halus
        cameraStepCounterRef.current += 1;
        if (cameraStepCounterRef.current >= CAMERA_UPDATE_EVERY || isLastPoint) {
          cameraStepCounterRef.current = 0;

          playbackMapRef.current?.animateToRegion(
            {
              latitude: nextPoint.latitude,
              longitude: nextPoint.longitude,
              latitudeDelta: 0.01,
              longitudeDelta: 0.01,
            },
            CAMERA_FOLLOW_DURATION
          );
        }

        timer = setTimeout(() => {
          setPlaybackIndex(nextIndex);
        }, PLAYBACK_STEP_DURATION);
      } else {
        setIsPlaying(false);
      }
    }

    return () => clearTimeout(timer);
  }, [isPlaying, playbackIndex, currentScreen, filteredFirebaseHistory]);

  if (currentScreen === "datePicker") {
    return (
      <SafeAreaView style={styles.fullScreenContainer}>
        <View style={styles.datePickerScreenHeader}>
          <Pressable
            style={({ pressed }) => [
              styles.backButton,
              pressed ? styles.buttonPressed : null,
            ]}
            onPress={() => {
              if (datePickerTarget === "playback" || datePickerTarget === "analysis") {
                setCurrentScreen("main");
              } else {
                setCurrentScreen("history");
              }
            }}
          >
            <Text style={styles.backButtonText}>BACK</Text>
          </Pressable>

          <View style={styles.datePickerScreenTitleBox}>
            <Text style={styles.historyScreenTitle1}>
              Pilih Tanggal History
            </Text>
            <Text style={styles.historyScreenSubtitle}>
              Pilih tanggal dulu, lalu map akan dibuka kembali.
            </Text>
          </View>
        </View>

        <ScrollView
          style={styles.datePickerScreenList}
          contentContainerStyle={styles.datePickerScreenContent}
          showsVerticalScrollIndicator={false}
        >
          <Pressable
            style={({ pressed }) => [
              styles.datePickerScreenItem,
              selectedHistoryDate === "ALL"
                ? styles.datePickerScreenItemActive
                : null,
              pressed ? styles.buttonPressed : null,
            ]}
            onPress={() => selectHistoryDateSafely("ALL")}
          >
            <Text
              style={[
                styles.datePickerScreenItemText,
                selectedHistoryDate === "ALL"
                  ? styles.datePickerScreenItemTextActive
                  : null,
              ]}
            >
              Semua tanggal
            </Text>
            <Text
              style={[
                styles.datePickerScreenItemMeta,
                selectedHistoryDate === "ALL"
                  ? styles.datePickerScreenItemTextActive
                  : null,
              ]}
            >
              {firebaseHistory.length} titik
            </Text>
          </Pressable>

          {historyDateKeys.map((dateKey) => {
            const count = firebaseHistory.filter(
              (point) => point.dateKey === dateKey
            ).length;

            return (
              <Pressable
                key={dateKey}
                style={({ pressed }) => [
                  styles.datePickerScreenItem,
                  selectedHistoryDate === dateKey
                    ? styles.datePickerScreenItemActive
                    : null,
                  pressed ? styles.buttonPressed : null,
                ]}
                onPress={() => selectHistoryDateSafely(dateKey)}
              >
                <Text
                  style={[
                    styles.datePickerScreenItemText,
                    selectedHistoryDate === dateKey
                      ? styles.datePickerScreenItemTextActive
                      : null,
                  ]}
                >
                  {formatDateLabel(dateKey)}
                </Text>
                <Text
                  style={[
                    styles.datePickerScreenItemMeta,
                    selectedHistoryDate === dateKey
                      ? styles.datePickerScreenItemTextActive
                      : null,
                  ]}
                >
                  {count} titik
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </SafeAreaView>
    );
  }
  if (currentScreen === "playback") {
    const currentPoint = filteredFirebaseHistory[playbackIndex];

    return (
      <SafeAreaView style={styles.fullScreenContainer}>
        <View style={styles.historyHeaderBar}>
          <Pressable
            style={({ pressed }) => [styles.backButton, pressed ? styles.buttonPressed : null]}
            onPress={() => setCurrentScreen("main")}
          >
            <Text style={styles.backButtonText}>BACK</Text>
          </Pressable>

          <View style={styles.historyHeaderCenter}>
            <Text style={styles.historyScreenTitle}>Simulasi Perjalanan</Text>
            <Text style={styles.historyScreenSubtitle}>
              {filteredFirebaseHistory.length > 0
                ? `Titik ke ${playbackIndex + 1} dari ${filteredFirebaseHistory.length} | ${selectedDateLabel}`
                : "Tidak ada data"}
            </Text>
          </View>

          <Pressable
            style={({ pressed }) => [styles.backButton, pressed ? styles.buttonPressed : null]}
            onPress={() => {
              setDatePickerTarget("playback");
              setCurrentScreen("datePicker");
            }}
          >
            <Text style={styles.backButtonText}>GANTI</Text>
          </Pressable>
        </View>

        <View style={styles.fullMapBox}>
          <MapView
            ref={playbackMapRef}
            provider={PROVIDER_GOOGLE}
            style={styles.map}
            initialRegion={historyMapRegion}
            mapType="standard"
          >
            {filteredFirebaseHistory.length >= 2 && (
              <MapPolyline
                coordinates={filteredFirebaseHistory.map((p) => ({
                  latitude: p.latitude,
                  longitude: p.longitude,
                }))}
                strokeColor={THEME.neutral}
                strokeWidth={4}
              />
            )}

            {filteredFirebaseHistory.length > 0 && currentPoint && (
              <Marker
                coordinate={{ latitude: currentPoint.latitude, longitude: currentPoint.longitude }}
                anchor={{ x: 0.5, y: 0.5 }}
              >
                <View style={{ transform: [{ rotate: `${markerRotation - 90}deg` }] }}>
                  <Image source={carIcon} style={styles.carMarkerImage} />
                </View>
              </Marker>
            )}
          </MapView>

          <View style={styles.playbackControls}>
            <View style={styles.playbackInfoRow}>
              <Text style={styles.playbackInfoText}>Waktu {currentPoint?.label ?? "-"}</Text>
              <Text style={styles.playbackInfoText}>
                Suhu {formatSensor(currentPoint?.temperature ?? null, "C")}
              </Text>
              <Text style={styles.playbackInfoText}>
                Kelembapan {formatSensor(currentPoint?.humidity ?? null, "%")}
              </Text>
            </View>

            <View style={{ flexDirection: "row", gap: 10 }}>
              <Pressable
                style={[styles.playBtn, isPlaying ? styles.playBtnActive : null]}
                onPress={() => {
                  if (filteredFirebaseHistory.length === 0) return;
                  if (playbackIndex >= filteredFirebaseHistory.length - 1) {
                    restartPlayback();
                    setTimeout(() => setIsPlaying(true), 50);
                  } else {
                    setIsPlaying((prev) => !prev);
                  }
                }}
              >
                <Text style={styles.playBtnText}>{isPlaying ? "PAUSE" : "PLAY"}</Text>
              </Pressable>

              <Pressable style={styles.replayBtn} onPress={restartPlayback}>
                <Text style={styles.playBtnText}>REPLAY</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </SafeAreaView>
    );
  }

if (currentScreen === "analysis") {
  const stats = computeTripStats(filteredFirebaseHistory);
  const tempValues = filteredFirebaseHistory.map((p) => p.temperature);
  const humidityValues = filteredFirebaseHistory.map((p) => p.humidity);

  return (
    <SafeAreaView style={styles.fullScreenContainer}>
      <View style={styles.historyHeaderBar}>
        <Pressable
          style={({ pressed }) => [styles.backButton, pressed ? styles.buttonPressed : null]}
          onPress={() => setCurrentScreen("main")}
        >
          <Text style={styles.backButtonText}>BACK</Text>
        </Pressable>

        <View style={styles.historyHeaderCenter}>
          <Text style={styles.historyScreenTitle}>Analisis Data</Text>
          <View style={styles.statChipRow}>
            <View style={styles.statChip}>
              <Text style={styles.statChipText}>{filteredFirebaseHistory.length} titik</Text>
            </View>
            <View style={[styles.statChip, styles.statChipNeutral]}>
              <Text style={[styles.statChipText, styles.statChipTextNeutral]}>
                {selectedDateLabel}
              </Text>
            </View>
          </View>
        </View>

        <Pressable
          style={({ pressed }) => [styles.backButton, pressed ? styles.buttonPressed : null]}
          onPress={() => {
            setDatePickerTarget("analysis");
            setCurrentScreen("datePicker");
          }}
        >
          <Text style={styles.backButtonText}>GANTI</Text>
        </Pressable>
      </View>

      <ScrollView
        style={styles.analysisScrollLight}
        contentContainerStyle={styles.analysisScrollContent}
      >
        {filteredFirebaseHistory.length < 2 ? (
          <View style={styles.chartEmptyBoxLight}>
            <Text style={styles.chartEmptyTextLight}>Data tidak cukup untuk dianalisis</Text>
          </View>
        ) : (
          <>
            <View style={styles.statGrid}>
              <View style={styles.statCardLight}>
                <Text style={styles.statCardLabelLight}>JARAK TOTAL</Text>
                <Text style={styles.statCardValueLight}>{stats.totalDistanceKm.toFixed(2)} km</Text>
              </View>
              <View style={styles.statCardLight}>
                <Text style={styles.statCardLabelLight}>DURASI</Text>
                <Text style={styles.statCardValueLight}>{stats.durationMinutes.toFixed(1)} min</Text>
              </View>
            </View>

            <View style={styles.statGrid}>
              <View style={styles.statCardLight}>
                <Text style={styles.statCardLabelLight}>KECEPATAN RATA-RATA</Text>
                <Text style={styles.statCardValueLight}>{stats.avgSpeedKmh.toFixed(1)} km/j</Text>
              </View>
              <View style={styles.statCardLight}>
                <Text style={styles.statCardLabelLight}>KECEPATAN MAX</Text>
                <Text style={styles.statCardValueLight}>{stats.maxSpeedKmh.toFixed(1)} km/j</Text>
              </View>
            </View>

            <View style={styles.statGrid}>
              <View style={styles.statCardLight}>
                <Text style={styles.statCardLabelLight}>SUHU (AVG / MIN / MAX)</Text>
                <Text style={styles.statCardValueLight}>
                  {stats.avgTemp?.toFixed(1) ?? "-"} / {stats.minTemp?.toFixed(1) ?? "-"} / {stats.maxTemp?.toFixed(1) ?? "-"} C
                </Text>
              </View>
              <View style={styles.statCardLight}>
                <Text style={styles.statCardLabelLight}>KELEMBAPAN (AVG / MIN / MAX)</Text>
                <Text style={styles.statCardValueLight}>
                  {stats.avgHumidity?.toFixed(1) ?? "-"} / {stats.minHumidity?.toFixed(1) ?? "-"} / {stats.maxHumidity?.toFixed(1) ?? "-"} %
                </Text>
              </View>
            </View>

          <View style={styles.chartCardLight}>
            <Text style={styles.chartCardTitleLight}>Grafik Suhu vs Waktu</Text>
            <LineChartMini
              data={tempValues}
              labels={filteredFirebaseHistory.map((p) => p.label)}
              color={THEME.accent}
              unit="°C"
              visibleWidth={260}
              pointGap={26}
            />
          </View>

          <View style={styles.chartCardLight}>
            <Text style={styles.chartCardTitleLight}>Grafik Kelembapan vs Waktu</Text>
            <LineChartMini
              data={humidityValues}
              labels={filteredFirebaseHistory.map((p) => p.label)}
              color={THEME.success}
              unit="%"
              visibleWidth={260}
              pointGap={26}
            />
          </View>

            <View style={styles.chartCardLight}>
              <Text style={styles.chartCardTitleLight}>Peta Sebaran Suhu (Heatmap)</Text>
              <View style={styles.analysisMapBox}>
                <MapView
                  provider={PROVIDER_GOOGLE}
                  style={styles.map}
                  initialRegion={getBoundingRegion(filteredFirebaseHistory)}
                  mapType="standard"
                >
                {filteredFirebaseHistory.slice(1).map((point, i) => {
                  const prev = filteredFirebaseHistory[i];
                const segmentTemp =
                  point.temperature !== null && prev.temperature !== null
                    ? (point.temperature + prev.temperature) / 2
                    : point.temperature ?? prev.temperature;

                const color = getHeatColor(segmentTemp, stats.minTemp ?? 0, stats.maxTemp ?? 1);
                // console.log(`Segment ${i}: temp=${segmentTemp}, color=${color}`);

                return (
                  <MapPolyline
                    key={`heat-${i}`}
                    coordinates={[
                      { latitude: prev.latitude, longitude: prev.longitude },
                      { latitude: point.latitude, longitude: point.longitude },
                    ]}
                    strokeColors={[color, color]}
                    strokeWidth={5}
                  />
                );
              })}
                </MapView>
              </View>
                <View style={styles.heatLegendRow}>
                  <Text style={styles.heatLegendText}>Dingin</Text>
                  <LinearGradient
                    colors={["#2563EB", "#FACC15", "#EF4444"]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={styles.heatLegendBar}
                  />
                  <Text style={styles.heatLegendText}>Panas</Text>
                </View>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
  if (currentScreen === "history") {
    return (
      <SafeAreaView style={styles.fullScreenContainer}>
    <View style={styles.historyHeaderBar}>
      <Pressable
        style={({ pressed }) => [
          styles.backButton,
          pressed ? styles.buttonPressed : null,
        ]}
        onPress={() => setCurrentScreen("main")}
      >
        <Text style={styles.backButtonText}>BACK</Text>
      </Pressable>

      <View style={styles.historyHeaderCenter}>
        <Text style={styles.historyScreenTitle}>History Perjalanan RC</Text>
        <View style={styles.statChipRow}>
          <View style={styles.statChip}>
            <Text style={styles.statChipText}>{filteredFirebaseHistory.length} titik</Text>
          </View>
          <View style={[styles.statChip, styles.statChipNeutral]}>
            <Text style={[styles.statChipText, styles.statChipTextNeutral]}>
              {selectedDateLabel}
            </Text>
          </View>
        </View>
      </View>

      <Pressable
        style={({ pressed }) => [
          styles.deleteButton,
          selectedHistoryDate === "ALL"
            ? styles.deleteButtonDisabled
            : null,
          pressed ? styles.buttonPressed : null,
        ]}
        onPress={confirmDeleteSelectedDate}
      >
        <Text style={styles.deleteButtonText}>DELETE DATE</Text>
      </Pressable>
    </View>

      <View style={styles.fullMapBox}>
        <View style={styles.mapFilterOverlay}>
          <Pressable
            style={({ pressed }) => [
              styles.headerFilterButton,
              selectedHistoryDate === "ALL"
                ? styles.headerFilterButtonActive
                : null,
              pressed ? styles.buttonPressed : null,
            ]}
            onPress={() => setSelectedHistoryDate("ALL")}
          >
            <Text
              style={[
                styles.headerFilterText,
                selectedHistoryDate === "ALL"
                  ? styles.headerFilterTextActive
                  : null,
              ]}
            >
              SEMUA
            </Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.headerDateButton,
              selectedHistoryDate !== "ALL"
                ? styles.headerDateButtonActive
                : null,
              pressed ? styles.buttonPressed : null,
            ]}
            onPress={openDatePickerScreen}
          >
            <Text
              style={[
                styles.headerDateButtonText,
                selectedHistoryDate !== "ALL"
                  ? styles.headerDateButtonTextActive
                  : null,
              ]}
              numberOfLines={1}
            >
              {selectedHistoryDate === "ALL"
                ? "PILIH TANGGAL"
                : formatDateLabel(selectedHistoryDate)}
            </Text>
          </Pressable>
        </View>

        <MapView
          ref={historyMapRef}
          provider={PROVIDER_GOOGLE}
          style={styles.map}
          initialRegion={historyMapRegion}
          showsCompass
          showsScale
          mapType="standard"
        >
            {filteredFirebaseHistory.length >= 2 && (
              <MapPolyline
                coordinates={filteredFirebaseHistory.map((point) => ({
                  latitude: point.latitude,
                  longitude: point.longitude,
                }))}
                strokeColor="#2563EB"
                strokeWidth={4}
              />
            )}

            {displayedHistoryMarkers.map((point, index) => (
            <Marker
              key={`${point.capturedAtMs}-${index}`}
              coordinate={{ latitude: point.latitude, longitude: point.longitude }}
              pinColor={THEME.accent}
            >
              <PointCallout
                number={index + 1}
                dateLabel={formatDateLabel(point.dateKey)}
                timeLabel={point.label}
                temperature={point.temperature}
                humidity={point.humidity}
              />
            </Marker>
            ))}
          </MapView>

          {historyLoading && (
            <View style={styles.loadingOverlay}>
              <Text style={styles.loadingText}>Memuat Realtime Database...</Text>
            </View>
          )}
        </View>
      </SafeAreaView>
    );
  }

  // ========================================================
  // UI
  // ========================================================
  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.layout}>
        {/* MAP BESAR DI ATAS */}
        <View style={styles.mapSection}>
          <MapView
            ref={mapRef}
            provider={PROVIDER_GOOGLE}
            style={styles.map}
            initialRegion={DEFAULT_REGION}
            onRegionChangeComplete={handleRegionChangeComplete}
            showsUserLocation={false}
            showsCompass
            showsScale
            mapType="standard"
          >
            {locationHistory.length >= 2 && (
              <MapPolyline
                coordinates={locationHistory.map((point) => ({
                  latitude: point.latitude,
                  longitude: point.longitude,
                }))}
                strokeColor="#2563EB"
                strokeWidth={4}
              />
            )}

            {locationHistory.map((point, index) => (
              <Marker
                key={`${point.label}-${index}`}
                coordinate={{
                  latitude: point.latitude,
                  longitude: point.longitude,
                }}
                anchor={{ x: 0.5, y: 0.5 }}
                title={`Titik GPS #${index + 1}`}
                description={`Waktu ${point.label} | Suhu ${formatSensor(
                  point.temperature,
                  "C"
                )} | Kelembapan ${formatSensor(
                  point.humidity,
                  "%"
                )}`}
              >
                <View style={styles.numberedMarker}>
                  <Text style={styles.numberedMarkerText}>{index + 1}</Text>
                </View>
              </Marker>
            ))}

            <Marker coordinate={markerCoordinate}>
              <View style={styles.markerBubble}>
                <Text style={styles.markerTitle}>RC GPS</Text>
                <Text style={styles.markerText}>
                  {formatSensor(temperature, "C")}
                </Text>
                <Text style={styles.markerText}>
                  {formatSensor(humidity, "%")}
                </Text>
              </View>
              <View style={styles.markerPin} />
            </Marker>
          </MapView>

          <View style={styles.mapTopBar}>
            <View>
              <Text style={styles.mapTitle}>
                GPS {gpsValid ? "AKTIF" : "DEFAULT"} | {satellites} SAT
              </Text>
              <Text style={styles.mapSubtitle} numberOfLines={1}>
                Lat {latitude.toFixed(6)} | Lon {longitude.toFixed(6)}
              </Text>
            </View>
          </View>

          <Pressable
            style={({ pressed }) => [
              styles.fullMapButton,
              pressed ? styles.buttonPressed : null,
            ]}
            onPress={openHistoryScreen}
          >
            <Text style={styles.fullMapButtonText}>FULL MAP</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [
              styles.playbackEntryButton,
              pressed ? styles.buttonPressed : null,
            ]}
            onPress={() => {
              setDatePickerTarget("playback");
              void loadFirebaseHistory();
              setCurrentScreen("datePicker");
            }}
          >
            <Text style={styles.playbackEntryButtonText}>LIHAT PERJALANAN</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [
              styles.analysisEntryButton,
              pressed ? styles.buttonPressed : null,
            ]}
            onPress={() => {
              setDatePickerTarget("analysis");
              void loadFirebaseHistory();
              setCurrentScreen("datePicker");
            }}
          >
            <Text style={styles.analysisEntryButtonText}>ANALISIS DATA</Text>
          </Pressable>

          <View style={styles.zoomPanel}>
            <Pressable
              style={({ pressed }) => [
                styles.zoomButton,
                pressed ? styles.buttonPressed : null,
              ]}
              onPress={() => zoomMap("in")}
            >
              <Text style={styles.zoomText}>+</Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.zoomButton,
                pressed ? styles.buttonPressed : null,
              ]}
              onPress={() => zoomMap("out")}
            >
              <Text style={styles.zoomText}>-</Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.focusButton,
                pressed ? styles.buttonPressed : null,
              ]}
              onPress={focusRobot}
            >
              <Text style={styles.focusText}>FOCUS</Text>
            </Pressable>
          </View>

        </View>

        {/* CONTROL BAR DI BAWAH */}
        <View style={styles.controlSection}>
          <View style={styles.steerColumn}>
            <Text style={[styles.sectionTitle, { textAlign: "center" }]}>STEERING</Text>
            <View style={styles.steerRow}>
              <ControlButton
                label="◀"
                fillVertical
                onPressIn={() => setSteering("L")}
                onPressOut={() => setSteering("C")}
              />
              <ControlButton
                label="▶"
                fillVertical
                onPressIn={() => setSteering("R")}
                onPressOut={() => setSteering("C")}
              />
            </View>
          </View>

          <View style={styles.middlePanel}>
            <View style={styles.sensorGrid}>
              <SensorMiniCard
                label="SUHU"
                value={formatSensor(temperature, "C")}
              />
              <SensorMiniCard
                label="KELEMBAPAN"
                value={formatSensor(humidity, "%")}
              />
            </View>

            <View style={styles.modeRow}>
              <Pressable
                style={({ pressed }) => [
                  styles.lineFollowerButton,
                  lineFollowerOn
                    ? styles.lineFollowerActive
                    : styles.lineFollowerInactive,
                  pressed ? styles.buttonPressed : null,
                ]}
                onPress={toggleLineFollower}
              >
                <Text style={styles.modeButtonTitle}>LINE FOLLOWER</Text>
                <Text style={styles.modeButtonValue}>
                  {lineFollowerOn ? "ON" : "OFF"}
                </Text>
              </Pressable>

              <Pressable
                style={({ pressed }) => [
                  styles.resetButton,
                  pressed ? styles.buttonPressed : null,
                ]}
                onPress={confirmResetWiFi}
              >
                <Text style={styles.resetText}>RESET WIFI</Text>
              </Pressable>
            </View>

            <View style={styles.statusCard}>
              <Text style={styles.statusValue} numberOfLines={1}>
                MQTT {connected ? "CONNECTED" : "DISCONNECTED"} | {lastStatus}
              </Text>
              <Text style={styles.statusMeta} numberOfLines={1}>
                {carState} | {cameraState} | {locationSource} | {lastTelemetry}
              </Text>
              <Text style={styles.statusMeta} numberOfLines={1}>
                {firebaseSaveStatus}
              </Text>
            </View>
          </View>

        <View style={styles.steerColumn}>
          <Text style={[styles.sectionTitle, { textAlign: "center" }]}>DRIVE</Text>
          <View style={styles.driveRow}>
            <ControlButton
              label="▲"
              fillVertical
              onPressIn={() => setDrive("F")}
              onPressOut={() => setDrive("S")}
            />
            <ControlButton
              label="▼"
              fillVertical
              onPressIn={() => setDrive("B")}
              onPressOut={() => setDrive("S")}
            />
          </View>
        </View>
        </View>
      </View>
    </SafeAreaView>
  );
}

// ==========================================================
// SENSOR MINI CARD
// ==========================================================
function SensorMiniCard({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <View style={styles.sensorMiniCard}>
      <Text style={styles.sensorMiniLabel}>{label}</Text>
      <Text style={styles.sensorMiniValue}>{value}</Text>
    </View>
  );
}
  function LineChartMini({
    data,
    labels,
    color,
    unit = "",
    height = 120,
    visibleWidth = 260,
    pointGap = 26,
  }: {
    data: (number | null)[];
    labels?: string[];
    color: string;
    unit?: string;
    height?: number;
    visibleWidth?: number;
    pointGap?: number;
  }) {
    const validEntries = data
      .map((v, i) => ({ v, i }))
      .filter((e): e is { v: number; i: number } => e.v !== null);

    if (validEntries.length < 2) {
      return (
        <View style={[styles.chartEmptyBox, { height, width: visibleWidth }]}>
          <Text style={styles.chartEmptyText}>Data tidak cukup</Text>
        </View>
      );
    }

    const Y_AXIS_WIDTH = 52;
    const PADDING_LEFT_INNER = 14;
    const PADDING_RIGHT_INNER = 50; // ruang untuk label nilai terakhir
    const PADDING_TOP = 10;
    const PADDING_BOTTOM = 28;

    const chartHeight = height - PADDING_TOP - PADDING_BOTTOM;
    const scrollWidth = Math.max(
      visibleWidth,
      data.length * pointGap + PADDING_LEFT_INNER + PADDING_RIGHT_INNER
    );

    const rawMin = Math.min(...validEntries.map((e) => e.v));
    const rawMax = Math.max(...validEntries.map((e) => e.v));
    const pad = (rawMax - rawMin) * 0.15 || 1;
    const min = rawMin - pad;
    const max = rawMax + pad;
    const range = max - min || 1;
    const midValue = (min + max) / 2;

    const yFor = (v: number) =>
      PADDING_TOP + chartHeight - ((v - min) / range) * chartHeight;

    const plotWidth = scrollWidth - PADDING_LEFT_INNER - PADDING_RIGHT_INNER;
    const stepX = plotWidth / (data.length - 1);
    const xFor = (i: number) => PADDING_LEFT_INNER + i * stepX;

    const pointsStr = data
      .map((v, i) => (v === null ? null : `${xFor(i)},${yFor(v)}`))
      .filter(Boolean)
      .join(" ");

    const lastEntry = validEntries[validEntries.length - 1];
    const lastX = xFor(lastEntry.i);
    const lastY = yFor(lastEntry.v);

    // Tentukan interval label jam: makin renggang pointGap, makin banyak label yang muat
    const MIN_LABEL_SPACING = 90; // jarak minimal antar label jam dalam piksel, naikkan kalau masih numpuk
    const labelStep = Math.max(1, Math.ceil(MIN_LABEL_SPACING / pointGap));
    const timeLabelIndices: number[] = [];
    if (labels && labels.length === data.length) {
      for (let i = 0; i < labels.length; i += labelStep) {
        timeLabelIndices.push(i);
      }
      if (timeLabelIndices[timeLabelIndices.length - 1] !== labels.length - 1) {
        timeLabelIndices.push(labels.length - 1);
      }
    }

    return (
      <View style={{ flexDirection: "row", height }}>
        {/* SUMBU Y - TETAP, TIDAK IKUT SCROLL */}
        <Svg width={Y_AXIS_WIDTH} height={height}>
          {[max, midValue, min].map((val, idx) => {
            const y = yFor(val);
            return (
              <SvgText
                key={idx}
                x={Y_AXIS_WIDTH - 6}
                y={y + 4}
                fontSize={11}
                fontWeight="700"
                fill={THEME.textSecondary}
                textAnchor="end"
              >
                {val.toFixed(1)}
              </SvgText>
            );
          })}
        </Svg>

        {/* AREA CHART - BISA DI-SCROLL HORIZONTAL */}
        <ScrollView horizontal style={{ width: visibleWidth }} showsHorizontalScrollIndicator>
          <Svg width={scrollWidth} height={height}>
            {/* garis bantu horizontal */}
            {[max, midValue, min].map((val, idx) => (
              <SvgLine
                key={idx}
                x1={0}
                y1={yFor(val)}
                x2={scrollWidth}
                y2={yFor(val)}
                stroke={THEME.border}
                strokeWidth={0.5}
                strokeDasharray="3,4"
              />
            ))}

            {/* garis data */}
            <SvgPolyline points={pointsStr} fill="none" stroke={color} strokeWidth={2} />

            {/* titik-titik data */}
            {validEntries.map((e) => (
              <SvgCircle key={e.i} cx={xFor(e.i)} cy={yFor(e.v)} r={2} fill={color} />
            ))}

            {/* titik terakhir ditonjolkan */}
            <SvgCircle cx={lastX} cy={lastY} r={4} fill={color} stroke="#FFFFFF" strokeWidth={1.4} />
            <SvgText
              x={lastX + 6}
              y={lastY - 8}
              fontSize={11}
              fontWeight="900"
              fill={color}
            >
              {`${lastEntry.v.toFixed(1)}${unit}`}
            </SvgText>

            {/* label jam di sumbu X - diperbanyak & diperbesar */}
            {timeLabelIndices.map((idx, k) => {
              const x = xFor(idx);
              const anchor =
                k === 0 ? "start" : k === timeLabelIndices.length - 1 ? "end" : "middle";
              return (
                <SvgText
                  key={idx}
                  x={x}
                  y={height - 6}
                  fontSize={11}
                  fontWeight="700"
                  fill={THEME.textMuted}
                  textAnchor={anchor}
                >
                  {labels![idx]}
                </SvgText>
              );
            })}
          </Svg>
        </ScrollView>
      </View>
    );
  }

      function PointCallout({
        number,
        dateLabel,
        timeLabel,
        temperature,
        humidity,
      }: {
        number: number;
        dateLabel: string;
        timeLabel: string;
        temperature: number | null;
        humidity: number | null;
      }) {
        return (
          <Callout tooltip>
            <View style={styles.calloutCard}>
              <View style={styles.calloutHeaderRow}>
                <View style={styles.calloutBadge}>
                  <Text style={styles.calloutBadgeText}>{number}</Text>
                </View>
                <Text style={styles.calloutDate}>{dateLabel}</Text>
              </View>

              <View style={styles.calloutDivider} />

              <View style={styles.calloutRow}>
                <Text style={styles.calloutLabel}>Waktu</Text>
                <Text style={styles.calloutValue}>{timeLabel}</Text>
              </View>
              <View style={styles.calloutRow}>
                <Text style={styles.calloutLabel}>Suhu</Text>
                <Text style={styles.calloutValue}>
                  {temperature === null ? "-" : `${temperature.toFixed(1)} C`}
                </Text>
              </View>
              <View style={styles.calloutRow}>
                <Text style={styles.calloutLabel}>Kelembapan</Text>
                <Text style={styles.calloutValue}>
                  {humidity === null ? "-" : `${humidity.toFixed(1)} %`}
                </Text>
              </View>
            </View>
          </Callout>
        );
      }

function PinMarker({ number }: { number: number }) {
  return (
    <View style={styles.pinWrapper}>
      <Svg width={30} height={40} viewBox="0 0 30 40">
        <Path
          d="M15 0C6.7 0 0 6.7 0 15c0 11.25 15 25 15 25s15-13.75 15-25C30 6.7 23.3 0 15 0z"
          fill={THEME.accent}
          stroke={THEME.textPrimary}
          strokeWidth={1.5}
        />
      </Svg>
      <View style={styles.pinNumberOverlay}>
        <Text style={styles.pinNumberText}>{number}</Text>
      </View>
    </View>
  );
}
// ==========================================================
// CONTROL BUTTON
// ==========================================================
function ControlButton({
  label,
  onPress,
  onPressIn,
  onPressOut,
  danger = false,
  small = false,
  fill = false,
  fillVertical = false
}: ControlButtonProps) {
  const [isPressed, setIsPressed] = useState(false);

  return (
    <Pressable
      style={[
        styles.controlButton,
        small ? styles.smallButton : null,
        danger ? styles.dangerButton : null,
        fill ? styles.fillButton : null,
        fillVertical ? styles.fillButtonVertical : null,
        isPressed ? styles.buttonPressed : null,
      ]}
      onTouchStart={() => {
        setIsPressed(true);
        onPressIn?.();
      }}
      onTouchEnd={() => {
        setIsPressed(false);
        onPressOut?.();
      }}
      onTouchCancel={() => {
        setIsPressed(false);
        onPressOut?.();
      }}
      onPress={() => {
        onPress?.();
      }}
    >
      <Text style={styles.controlButtonText}>{label}</Text>
    </Pressable>
  );
}

// ==========================================================
// STYLE
// ==========================================================
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#E5E7EB",
  },

  layout: {
    flex: 1,
    flexDirection: "column",
    padding: 8,
    gap: 8,
  },

  mapSection: {
    flex: 1,
    minHeight: 0,
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: THEME.bgPanel,
  },

  map: {
    flex: 1,
  },

  mapTopBar: {
    position: "absolute",
    top: 10,
    left: 10,
    width: 180,
    minHeight: 40,
    borderRadius: 8,
    backgroundColor: "rgba(15, 23, 42, 0.92)",
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderWidth: 0.5,
    borderColor: THEME.border,
  },

  mapTitle: {
    color: THEME.textPrimary,
    fontSize: 11,
    fontWeight: "900",
  },

  mapSubtitle: {
    color: THEME.textSecondary,
    fontSize: 9,
    fontWeight: "700",
    marginTop: 2,
  },

  fullMapButton: {
    position: "absolute",
    top: 10,
    right: 10,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: THEME.accent,
    alignItems: "center",
    justifyContent: "center",
  },

  fullMapButtonText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },
  zoomPanel: {
    position: "absolute",
    right: 10,
    bottom: 10,
    alignItems: "center",
    gap: 6,
  },
  zoomButton: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: THEME.bgPanel,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 0.5,
    borderColor: THEME.border,
    elevation: 4,
  },
  zoomText: {
    color: THEME.textPrimary,
    fontSize: 25,
    fontWeight: "900",
    lineHeight: 28,
  },

  focusButton: {
    width: 64,
    height: 34,
    borderRadius: 8,
    backgroundColor: THEME.accent,
    alignItems: "center",
    justifyContent: "center",
  },

  focusText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },
  markerBubble: {
    minWidth: 82,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "#0F172A",
    alignItems: "center",
  },

  markerTitle: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },

  markerText: {
    color: "#E0F2FE",
    fontSize: 10,
    fontWeight: "700",
    marginTop: 1,
  },

  markerPin: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: "#EF4444",
    borderWidth: 2,
    borderColor: "#FFFFFF",
    alignSelf: "center",
    marginTop: 3,
  },

  controlSection: {
    height: 162,
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
    backgroundColor: THEME.bgPanelAlt,
    borderRadius: 8,
    padding: 8,
  },
  sensorGrid: {
    height: 46,
    flexDirection: "row",
    gap: 7,
  },

  middlePanel: {
    flex: 1,
    gap: 5,
  },

  sensorMiniCard: {
    flex: 1,
    backgroundColor: THEME.bgPanel,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 8,
    justifyContent: "center",
    borderWidth: 0.5,
    borderColor: THEME.border,
  },

  sensorMiniLabel: {
    color: THEME.textSecondary,
    fontSize: 8,
    fontWeight: "900",
  },

  sensorMiniValue: {
    color: THEME.accent,
    fontSize: 15,
    fontWeight: "900",
    marginTop: 2,
  },

  statusCard: {
    backgroundColor: THEME.bgPanel,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 5,
    justifyContent: "center",
    borderWidth: 0.5,
    borderColor: THEME.border,
  },
  statusValue: {
    color: THEME.textPrimary,
    fontSize: 10,
    fontWeight: "900",
  },

  statusMeta: {
    color: THEME.textSecondary,
    fontSize: 9,
    fontWeight: "700",
    marginTop: 1,
  },

  modeRow: {
    height: 42,
    flexDirection: "row",
    gap: 6,
  },

  lineFollowerButton: {
    flex: 1,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },

  lineFollowerActive: {
    backgroundColor: THEME.success,
  },

  lineFollowerInactive: {
    backgroundColor: THEME.neutral,
  },

  modeButtonTitle: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },

  modeButtonValue: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "900",
    marginTop: 1,
  },

  resetButton: {
    flex: 1,
    borderRadius: 8,
    backgroundColor: THEME.dangerPressed,
    alignItems: "center",
    justifyContent: "center",
  },

  resetText: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
  },

  steerColumn: {
    width: 220,
    backgroundColor: THEME.bgPanel,
    borderRadius: 8,
    padding: 4,
    borderWidth: 0.5,
    borderColor: THEME.border,
  },
  steerRow: {
    flex: 1, // Mengisi sisa ruang kosong ke bawah
    flexDirection: "row", // Menjadikan tombol menyamping (kiri-kanan)
    gap: 4,
    marginTop: 4,
  },
  fillButton: {
    flex: 1,
    width: undefined, // Menghilangkan setingan width: 104 bawaan
    height: "100%",   // Kunci agar tinggi tombol memenuhi ruangan dari atas ke bawah
    marginVertical: 0,
  },

driveColumn: {
  width: 150,
  alignItems: "center",
  justifyContent: "center",
  backgroundColor: THEME.bgPanel,
  borderRadius: 8,
  paddingVertical: 5,
  borderWidth: 0.5,
  borderColor: THEME.border,
},

  sectionTitle: {
    color: THEME.textSecondary,
    fontSize: 9,
    fontWeight: "900",
    marginBottom: 3,
  },

  controlButton: {
    width: 104,
    height: 36,
    backgroundColor: THEME.accent,
    borderRadius: 8,
    marginVertical: 2,
    alignItems: "center",
    justifyContent: "center",
  },

  smallButton: {
    width: 116,
    height: 34,
  },

  dangerButton: {
    backgroundColor: THEME.danger,
  },

  buttonPressed: {
    opacity: 0.75,
    transform: [{ scale: 0.96 }],
  },

  controlButtonText: {
    color: "#1a1646",
    fontWeight: "900",
    fontSize: 32,
  },

  fullScreenContainer: {
    flex: 1,
    backgroundColor: "#E5E7EB",
  },

historyHeaderBar: {
  height: 58,
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
  paddingHorizontal: 10,
  paddingVertical: 8,
  backgroundColor: "#ede9d8",
  borderRadius: 8
},
driveRow: {
  flex: 1,
  flexDirection: "column",
  gap: 4,
  marginTop: 4,
},
  historyHeaderCenter: {
    flex: 1,
    alignItems: "center",
  },

historyScreenTitle: {
  color: 'black',
  fontSize: 14,
  fontWeight: "900",
},
historyScreenTitle1: {
  color: 'white',
  fontSize: 14,
  fontWeight: "900",
},
historyScreenSubtitle: {
  color: THEME.textSecondary,
  fontSize: 10,
  fontWeight: "800",
  marginTop: 2,
},

backButton: {
  width: 76,
  height: 40,
  borderRadius: 8,
  backgroundColor: THEME.accent,
  alignItems: "center",
  justifyContent: "center",
},

backButtonText: {
  color: "#0F172A",
  fontSize: 11,
  fontWeight: "900",
},

  headerFilterGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },

headerFilterButton: {
  width: 64,
  height: 40,
  borderRadius: 8,
  backgroundColor: THEME.bgPanel,
  borderWidth: 0.5,
  borderColor: THEME.border,
  alignItems: "center",
  justifyContent: "center",
},

headerFilterButtonActive: {
  backgroundColor: THEME.accent,
},

headerFilterText: {
  color: THEME.textSecondary,
  fontSize: 10,
  fontWeight: "900",
},

headerFilterTextActive: {
  color: "#0F172A",
},

headerDateButton: {
  width: 116,
  height: 40,
  borderRadius: 8,
  backgroundColor: THEME.bgPanel,
  borderWidth: 1,
  borderColor: THEME.border,
  alignItems: "center",
  justifyContent: "center",
  paddingHorizontal: 8,
},

headerDateButtonActive: {
  backgroundColor: "rgb(255, 223, 200)",
  borderColor: THEME.accent,
},

headerDateButtonText: {
  color: THEME.textSecondary,
  fontSize: 10,
  fontWeight: "900",
},

headerDateButtonTextActive: {
  color: THEME.accent,
},

deleteButton: {
  width: 100,
  height: 40,
  borderRadius: 8,
  backgroundColor: THEME.danger,
  alignItems: "center",
  justifyContent: "center",
},

  deleteButtonText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "900",
  },

deleteButtonDisabled: {
  backgroundColor: THEME.neutral,
},


  dateFilterChipActive: {
    backgroundColor: "#2563EB",
  },

datePickerScreenHeader: {
  height: 58,
  flexDirection: "row",
  alignItems: "center",
  gap: 8,
  paddingHorizontal: 10,
  paddingVertical: 8,
  backgroundColor: THEME.bgPanelAlt,
  borderRadius: 8
},

  datePickerScreenTitleBox: {
    flex: 1,
    alignItems: "center",
    paddingRight: 84,
  },

  datePickerScreenList: {
    flex: 1,
  },

  datePickerScreenContent: {
    padding: 12,
    gap: 9,
  },

datePickerScreenItem: {
  minHeight: 56,
  borderRadius: 12,
  backgroundColor: THEME.bgPanel,
  paddingHorizontal: 14,
  paddingVertical: 10,
  justifyContent: "center",
  borderWidth: 1,
  borderColor: THEME.border,
},

datePickerScreenItemActive: {
  backgroundColor: THEME.accent,
  borderColor: THEME.accent,
},

datePickerScreenItemText: {
  color: THEME.textPrimary,
  fontSize: 14,
  fontWeight: "900",
},

datePickerScreenItemMeta: {
  color: THEME.textSecondary,
  fontSize: 11,
  fontWeight: "800",
  marginTop: 3,
},

datePickerScreenItemTextActive: {
  color: "#0F172A",
},

fullMapBox: {
  flex: 1,
  margin: 8,
  borderRadius: 8,
  overflow: "hidden",
  backgroundColor: THEME.bgPanel,
},
  loadingOverlay: {
    position: "absolute",
    left: 12,
    bottom: 12,
    borderRadius: 8,
    backgroundColor: "rgba(15, 23, 42, 0.85)",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },

  loadingText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "900",
  },
  numberedMarker: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: 4,
    borderRadius: 12,
    backgroundColor: "#2563EB",
    borderWidth: 2,
    borderColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },

  numberedMarkerText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "900",
  },
  playbackEntryButton: {
    position: "absolute",
    top: 10,
    right: 100,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: THEME.accent,
    alignItems: "center",
    justifyContent: "center",
  },

  playbackEntryButtonText: {
    color: "#fafafa",
    fontSize: 10,
    fontWeight: "900",
  },

  playbackControls: {
    position: "absolute",
    bottom: 16,
    alignSelf: "center",
    backgroundColor: THEME.bgPanel,
    borderWidth: 0.5,
    borderColor: THEME.border,
    padding: 12,
    borderRadius: 12,
    alignItems: "center",
    gap: 8,
  },

  playbackInfoRow: {
    flexDirection: "row",
    gap: 16,
  },

  playbackInfoText: {
    fontSize: 12,
    fontWeight: "700",
    color: THEME.textSecondary,
  },

  playBtn: {
    backgroundColor: THEME.neutral,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
  },

  playBtnActive: {
    backgroundColor: THEME.dangerPressed,
  },

  replayBtn: {
    backgroundColor: THEME.accent,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 8,
  },

  playBtnText: {
    color: "#FFFFFF",
    fontWeight: "900",
    fontSize: 12,
  },
  carMarkerImage: {
    width: 54,
    height: 54,
    resizeMode: "contain",
  },
  pinContainer: {
    width: 34,
    height: 42,
    alignItems: "center",
    justifyContent: "flex-start",
  },

  pinBody: {
    width: 28,
    height: 28,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderBottomLeftRadius: 0,
    backgroundColor: THEME.accent,
    borderWidth: 2,
    borderColor: THEME.textPrimary,
    transform: [{ rotate: "-45deg" }],
    alignItems: "center",
    justifyContent: "center",
  },

  pinTextWrapper: {
    transform: [{ rotate: "45deg" }],
  },

  pinText: {
    color: "#0F172A",
    fontSize: 11,
    fontWeight: "900",
  },
  pinWrapper: {
  width: 30,
  height: 40,
  alignItems: "center",
},

pinNumberOverlay: {
  position: "absolute",
  top: 6,
  width: 30,
  alignItems: "center",
},

pinNumberText: {
  color: "#0F172A",
  fontSize: 11,
  fontWeight: "900",
},
fillButtonVertical: {
  flex: 1,
  width: "100%",
  height: undefined,
  marginVertical: 0,
},
calloutCard: {
  width: 180,
  backgroundColor: THEME.bgPanel,
  borderRadius: 10,
  borderWidth: 1,
  borderColor: THEME.accent,
  padding: 10,
},

calloutHeaderRow: {
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "space-between",
  marginBottom: 6,
},

calloutBadge: {
  width: 22,
  height: 22,
  borderRadius: 11,
  backgroundColor: THEME.accent,
  alignItems: "center",
  justifyContent: "center",
},

calloutBadgeText: {
  color: "#0F172A",
  fontSize: 11,
  fontWeight: "900",
},

calloutDate: {
  color: THEME.textSecondary,
  fontSize: 10,
  fontWeight: "800",
},

calloutDivider: {
  height: 1,
  backgroundColor: THEME.border,
  marginVertical: 6,
},

calloutRow: {
  flexDirection: "row",
  justifyContent: "space-between",
  marginBottom: 3,
},

calloutLabel: {
  color: THEME.textSecondary,
  fontSize: 13,
  fontWeight: "700",
},

calloutValue: {
  color: THEME.textPrimary,
  fontSize: 13,
  fontWeight: "900",
},
mapFilterOverlay: {
  position: "absolute",
  top: 10,
  left: 10,
  flexDirection: "row",
  gap: 6,
  zIndex: 10,
},
statChipRow: {
  flexDirection: "row",
  gap: 6,
  marginTop: 4,
},

statChip: {
  flexDirection: "row",
  alignItems: "center",
  paddingHorizontal: 8,
  paddingVertical: 3,
  borderRadius: 999,
  backgroundColor: "rgba(249, 115, 22, 0.15)",
  borderWidth: 0.5,
  borderColor: THEME.accent,
},

statChipText: {
  color: THEME.accent,
  fontSize: 9,
  fontWeight: "900",
},

statChipNeutral: {
  backgroundColor: THEME.bgPanel,
  borderColor: THEME.border,
},

statChipTextNeutral: {
  color: THEME.textSecondary,
},
analysisEntryButton: {
  position: "absolute",
  top: 62, // pas di bawah mapTopBar (kotak GPS status)
  left: 10,
  height: 36,
  paddingHorizontal: 12,
  borderRadius: 8,
  backgroundColor: THEME.accent,
  alignItems: "center",
  justifyContent: "center",
},

analysisEntryButtonText: {
  color: "#f7f7f9",
  fontSize: 10,
  fontWeight: "900",
},

analysisScroll: {
  flex: 1,
},

analysisScrollContent: {
  padding: 10,
  gap: 10,
},

statGrid: {
  flexDirection: "row",
  gap: 8,
},

statCard: {
  flex: 1,
  backgroundColor: THEME.bgPanel,
  borderRadius: 10,
  borderWidth: 0.5,
  borderColor: THEME.border,
  padding: 10,
},

statCardLabel: {
  color: THEME.textSecondary,
  fontSize: 8,
  fontWeight: "900",
},

statCardValue: {
  color: THEME.textPrimary,
  fontSize: 14,
  fontWeight: "900",
  marginTop: 4,
},
chartCard: {
  backgroundColor: THEME.bgPanel,
  borderRadius: 10,
  borderWidth: 0.5,
  borderColor: THEME.border,
  padding: 10,
  alignItems: "flex-start", // ganti dari "center" ke "flex-start" biar ScrollView bisa full width
},

chartCardTitle: {
  color: THEME.textPrimary,
  fontSize: 15,
  fontWeight: "900",
  alignSelf: "flex-start",
  marginBottom: 6,
},

chartEmptyBox: {
  alignItems: "center",
  justifyContent: "center",
  height: 70,
  width: "100%",
},

chartEmptyText: {
  color: THEME.textSecondary,
  fontSize: 10,
  fontWeight: "700",
},

analysisMapBox: {
  width: "100%",
  height: 180,
  borderRadius: 8,
  overflow: "hidden",
},

heatLegendRow: {
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  marginTop: 8,
},

heatLegendBar: {
  flex: 1,
  height: 6,
  borderRadius: 3,
},

heatLegendText: {
  color: THEME.textSecondary,
  fontSize: 9,
  fontWeight: "700",
},
statCardLight: {
  flex: 1,
  backgroundColor: "#FFFFFF",
  borderRadius: 10,
  borderWidth: 1,
  borderColor: "#E2E8F0",
  padding: 10,
},

statCardLabelLight: {
  color: "#64748B",
  fontSize: 8,
  fontWeight: "900",
},

statCardValueLight: {
  color: "#0F172A",
  fontSize: 14,
  fontWeight: "900",
  marginTop: 4,
},

chartCardLight: {
  backgroundColor: "#FFFFFF",
  borderRadius: 10,
  borderWidth: 1,
  borderColor: "#E2E8F0",
  padding: 10,
  alignItems: "flex-start",
},

chartCardTitleLight: {
  color: "#0F172A",
  fontSize: 11,
  fontWeight: "900",
  alignSelf: "flex-start",
  marginBottom: 6,
},

chartEmptyBoxLight: {
  alignItems: "center",
  justifyContent: "center",
  height: 70,
  width: "100%",
},

chartEmptyTextLight: {
  color: "#64748B",
  fontSize: 10,
  fontWeight: "700",
},

analysisScrollLight: {
  flex: 1,
  backgroundColor: "#F1F5F9",
},
});
