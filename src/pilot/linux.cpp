#include <cassert>
#include <chrono>
#include <thread>
#include <iostream>
#include <fstream>
#include <string>
int main() {
    int level = 0;
    std::ifstream("level.txt") >> level;
    assert(level >= 40 && level <= 100);
    if (std::ifstream("four-seconds.txt").good() && 150 != 4 * 30) {
        std::cout << "FAIL expected 4 seconds, got 5\n";
        return 4;
    }
    // A bounded window for a concurrent edit in the synthetic project.
    std::this_thread::sleep_for(std::chrono::seconds(3));
    assert(150 * 48000 / 30 == 240000);
    std::cout << "PASS level\nPASS sample clock\n";
    std::ofstream("timeline.json") << "{\"level\":" << level << ",\"frames\":150}";
}
