import sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
anchor = "| `groups.<group>.*` "
c1 = "`presentNamesAll`"
c2 = "the present persons plus the names of the active guest devices (option \"Detect guests\")"
row = "| " + c1.ljust(68) + " | " + c2.ljust(98) + " |\n"
i = s.index(anchor)
s = s[:i] + row + s[i:]
s = s.replace("    ### **WORK IN PROGRESS**\n-->\n", "    ### **WORK IN PROGRESS**\n-->\n### **WORK IN PROGRESS**\n* (@GermanBluefox) Added: state presence.presentNamesAll with the present persons and the active guest devices (#828)\n\n", 1)
open(p, 'w', encoding='utf-8').write(s)
