# boong

RoboRacer 차량의 ROS 2 데이터와 LiDAR 스캔을 확인하고 FTG 주행을 제어하는 Mac용 대시보드입니다.

## 시작하기

Python 3.10 이상과 최신 브라우저가 필요합니다. Python 패키지를 추가로 설치할 필요는 없습니다.

1. 기록만 확인할 때는 `python3 dashboard/server.py --offline --open`을 실행하고 **로그 열기**에서 FTG JSONL 파일을 선택합니다.
2. 실시간 연결에는 `~/.ssh/config`에 등록한 `boong-jetson` 별칭을 사용합니다. `ssh boong-jetson`으로 접속해 호스트 키와 키 인증을 먼저 확인합니다. 다른 별칭은 `BOONG_SSH_TARGET=my-jetson python3 dashboard/server.py --open`처럼 지정합니다.
3. Mac에서 **붕붕카 대시보드.command**를 열거나 `python3 dashboard/server.py --open`을 실행합니다. 기본 주소는 <http://127.0.0.1:8766/>입니다.

## 차량 측 전제 조건

- Jetson에 ROS 2 Humble, `~/f1tenth_ws/install/setup.bash`, `ackermann_msgs`, `vesc_msgs`, `urg_node`가 필요합니다.
- 차량 제어는 Jetson의 기존 `~/boongboong-race/race-prep.sh`에 의존합니다. 이 저장소에는 차량 스택과 펌웨어가 포함되지 않습니다. `auto-stack`, `ftg 0.35`, `FTG_WALL_BRAKE=true` 지원과 `/estop` 우선순위를 확인한 차량에서만 사용하세요.
- LiDAR 인터페이스는 `enP8p1s0`, 설정은 `~/f1tenth_ws/src/f1tenth_system/f1tenth_stack/config/sensors.yaml` 기준입니다. 저장 지도는 선택 사항입니다. `mapping/maps/map_*/map.pgm`과 같은 폴더의 `map.yaml`을 읽습니다.
- 원격 정지 버튼은 네트워크와 ROS에 의존합니다. 현장에서 독립적으로 정지할 수단을 확보하고 첫 시험은 바퀴를 띄운 채 진행하세요.

[화면 안내와 정지 절차](dashboard/README.md)

## 로컬 검증

```sh
python3 -m unittest discover -s dashboard -p 'test_*.py'
node --check dashboard/app.js
```

테스트에는 Jetson이 필요하지 않으며 실제 주행 명령을 전송하지 않습니다.
