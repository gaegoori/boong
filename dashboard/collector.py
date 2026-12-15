"""Jetson ROS telemetry and FTG interlock. Launched via SSH."""

import json
import math
import time
from pathlib import Path

import rclpy
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import Joy, LaserScan
from ackermann_msgs.msg import AckermannDriveStamped
from std_msgs.msg import Float64
from vesc_msgs.msg import VescStateStamped

rclpy.init(args=[])
node = rclpy.create_node(
    "boong_dashboard", enable_rosout=False, start_parameter_services=False
)
state = {}
last = {}
scan_times = []


def handle(msg, topic):
    global scan_valid, scan_time_ok
    now = time.monotonic()
    if topic == "/scan":
        scan_times.append(now)
        while scan_times and scan_times[0] < now - 1:
            scan_times.pop(0)
        if now - last.get(topic, 0) < 0.075:
            return
        age = time.time() - msg.header.stamp.sec - msg.header.stamp.nanosec / 1e9
        scan_time_ok = -0.05 <= age < 0.25
        scan_valid = any(
            math.isfinite(r) and msg.range_min <= r <= msg.range_max for r in msg.ranges
        )
        data = dict(
            angle_min=msg.angle_min,
            angle_increment=msg.angle_increment,
            range_min=msg.range_min,
            range_max=msg.range_max,
            ranges=[round(x, 3) if math.isfinite(x) else None for x in msg.ranges],
        )
    elif topic == "/sensors/core":
        s = msg.state
        data = {
            k: getattr(s, k)
            for k in (
                "voltage_input",
                "current_motor",
                "current_input",
                "duty_cycle",
                "fault_code",
            )
        }
        data["erpm"] = s.speed
    elif topic == "/joy":
        data = {"buttons": list(msg.buttons)}
    elif topic == "/commands/motor/speed":
        data = {"target_erpm": msg.data}
    else:
        data = dict(speed=msg.drive.speed, steering_angle=msg.drive.steering_angle)
    last[topic] = now
    state[topic] = {
        k: None if isinstance(v, float) and not math.isfinite(v) else v
        for k, v in data.items()
    }


for topic, kind in [
    ("/scan", LaserScan),
    ("/joy", Joy),
    ("/sensors/core", VescStateStamped),
    ("/commands/motor/speed", Float64),
] + [
    (t, AckermannDriveStamped)
    for t in ["/estop", "/ackermann_cmd", "/drive", "/ftg/drive", "/teleop"]
]:
    node.create_subscription(
        kind, topic, lambda msg, t=topic: handle(msg, t), qos_profile_sensor_data
    )

import os
import queue
import signal
import subprocess
import sys
import threading
import secrets

ROOT = Path.home() / "boongboong-race"
latch = ROOT / ".dashboard-stop"
driver = job = None
last_attempt = time.monotonic()
stop_pub = node.create_publisher(AckermannDriveStamped, "/estop", 10)
incoming = queue.SimpleQueue()
outgoing = queue.Queue(maxsize=1)
disconnected = threading.Event()
owner = None
deadline = 0
message = ""
nonce = secrets.token_hex(12)
stopped = latch.exists()
last_stop = 0
scan_time_ok = False


def read_commands():
    try:
        for line in sys.stdin:
            incoming.put(json.loads(line))
    finally:
        disconnected.set()


def send_frames():
    try:
        while True:
            print(
                json.dumps(outgoing.get(), allow_nan=False, separators=(",", ":")),
                flush=True,
            )
    except (OSError, ValueError):
        disconnected.set()


def zero():
    cmd = AckermannDriveStamped()
    cmd.header.stamp = node.get_clock().now().to_msg()
    stop_pub.publish(cmd)


def interrupt(process):
    if process and process.poll() is None:
        try:
            os.killpg(process.pid, signal.SIGINT)
        except ProcessLookupError:
            pass


def brake(reason):
    global stopped, owner, message, nonce
    zero()
    interrupt(job)
    owner = None
    stopped = True
    nonce = secrets.token_hex(12)
    message = reason
    try:
        latch.touch()
    except OSError:
        message += " · 정지 파일 저장 실패"


def evaluate(d, link):
    issues = []
    c = d.get("/sensors/core", {})
    pad = d.get("/joy", {}).get("buttons", [])
    if link != 1:
        issues.append("LiDAR 유선 링크")
    if "/scan" not in d or not scan_time_ok or not scan_valid:
        issues.append("스캔")
    if c.get("fault_code") != 0 or c.get("voltage_input") is None:
        issues.append("VESC")
    elif c["voltage_input"] < 11.1:
        issues.append("배터리 11.1V 미만")
    if len(pad) < 8 or pad[1]:
        issues.append("조이스틱")
    if "/estop" in d and not stopped:
        issues.append("차량 비상정지")
    if not stack:
        issues.append("차량 스택")
    return issues


def idle(d):
    buttons = d.get("/joy", {}).get("buttons", [])
    speed = d.get("/sensors/core", {}).get("erpm")
    return (
        len(buttons) >= 8
        and not any(buttons)
        and speed is not None
        and abs(speed) < 10
        and "/teleop" not in d
        and "/drive" not in d
        and node.count_publishers("/drive") == 0
        and node.count_publishers("/ftg/drive") == 0
        and job is None
    )


def command(req, now, d, issues):
    global owner, deadline, message, job, stopped, nonce
    action = req.get("action")
    if action == "stop":
        brake("대시보드 비상정지")
        return
    age = now - req.get("tick", 0)
    if req.get("nonce") != nonce or not 0 <= age < 0.65:
        return
    if action == "beat" and owner and owner == req.get("id"):
        deadline = req["tick"] + 1.0
    elif action == "reset" and stopped and idle(d):
        latch.unlink(missing_ok=True)
        stopped = False
        nonce = secrets.token_hex(12)
        message = "대시보드 정지 해제 · 출발 대기"
    elif action == "start" and not stopped and not owner and not issues and idle(d):
        owner = req["id"]
        deadline = req["tick"] + 1.0
        message = "FTG 실행 중"
        job = subprocess.Popen(
            ["./race-prep.sh", "ftg", "0.35"],
            cwd=ROOT,
            env=dict(os.environ, FTG_WALL_BRAKE="true"),
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


def maybe_driver(now, link):
    global last_attempt, driver
    if link != 1 or now - last_attempt < 5 or (driver and driver.poll() is None):
        return
    last_attempt = now
    if (
        node.count_publishers("/scan")
        or subprocess.run(
            ["pgrep", "-f", "^/opt/ros/humble/lib/urg_node/urg_node_driver"],
            stdout=subprocess.DEVNULL,
        ).returncode
        == 0
    ):
        return
    config = (
        Path.home() / "f1tenth_ws/src/f1tenth_system/f1tenth_stack/config/sensors.yaml"
    )
    if config.exists():
        driver = subprocess.Popen(
            [
                "/opt/ros/humble/lib/urg_node/urg_node_driver",
                "--ros-args",
                "--params-file",
                str(config),
            ],
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


for fn in (read_commands, send_frames):
    threading.Thread(target=fn, daemon=True).start()
for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    signal.signal(sig, lambda *_: disconnected.set())
next_send = check = 0
stack = False
scan_valid = False
try:
    while rclpy.ok() and not disconnected.is_set():
        rclpy.spin_once(node, timeout_sec=0.01)
        now = time.monotonic()
        if stopped and now - last_stop >= 0.018:
            zero()
            last_stop = now
        if now < check and incoming.empty():
            continue
        check = now + 0.025
        if job and job.poll() is not None:
            job = None
            if owner:
                brake("FTG 종료")
        try:
            link = int(Path("/sys/class/net/enP8p1s0/carrier").read_text())
        except (OSError, ValueError):
            link = None
        if not owner:
            maybe_driver(now, link)
        fresh = {
            t: v
            for t, v in state.items()
            if now - last[t] < (0.5 if t == "/joy" else 0.25)
        }
        if now >= next_send:
            stack = (
                node.count_subscribers("/drive") > 1
                and node.count_subscribers("/commands/motor/speed") > 1
                and node.count_publishers("/estop") > 1
                and node.count_publishers("/odom") > 0
            )
        issues = evaluate(fresh, link)
        if owner and (now >= deadline or issues):
            brake("연결 감시 시간 초과" if now >= deadline else " · ".join(issues))
        while not incoming.empty():
            command(incoming.get(), now, fresh, issues)
        if now < next_send:
            continue
        next_send = now + 0.1
        ready = idle(fresh)
        if not ready and not owner:
            issues.append("차량 정지 및 입력 중립")
        payload = dict(
            data=fresh,
            link=link,
            hz=sum(t > now - 1 for t in scan_times),
            time_ns=time.time_ns(),
            tick=now,
            nonce=nonce,
            active=bool(owner),
            stopped=stopped,
            ready=ready,
            issues=issues,
            message=message,
            vesc=Path("/dev/sensors/vesc").exists(),
            pad=Path("/dev/input/js0").exists(),
            lidar_driver=bool(node.count_publishers("/scan")),
            stack=stack,
        )
        if not outgoing.full():
            outgoing.put_nowait(payload)
finally:
    if owner or job:
        brake("대시보드 연결 종료")
    interrupt(driver)
    if stopped:
        for _ in range(25):
            zero()
            time.sleep(0.02)
    node.destroy_node()
    rclpy.try_shutdown()
