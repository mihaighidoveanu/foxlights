from foxlight_laptop.clock import ClockSync


def test_offset_from_the_fastest_round_trip():
    c = ClockSync()
    # room = local + 1000 ms; first sample has a slow, lopsided round trip
    c.add(t0=0.0, t1=1_090.0, t2=1_090.0, t3=100.0)
    c.add(t0=200.0, t1=1_205.0, t2=1_205.0, t3=210.0)
    assert abs(c.offset_ms - 1_000.0) < 0.5
    assert c.to_room_ms(5.0) == 5.0 * 1000 + c.offset_ms


def test_unsynced_clock_says_so():
    c = ClockSync()
    assert c.ready is False
